import {readdirSync, readFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  parseTemplate,
  TmplAstRecursiveVisitor,
  type TmplAstDeferredBlock,
  type TmplAstElement,
} from '@angular/compiler';
import ts from 'typescript';
import {describe, expect, it} from 'vitest';

/**
 * Guards COMMUNITY-26: a `@defer` block without `@error` turns any failed chunk
 * fetch (flaky mobile network, blocked request) into an uncaught NG0750. With
 * `@error`, Angular drops the failure silently, so the branch must also render
 * the reporter that records it in Sentry.
 */

const REPORTER_SELECTOR = 'app-defer-load-failure';

const appDir = dirname(fileURLToPath(import.meta.url));

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(path);
    const isTemplateSource =
      entry.name.endsWith('.html') ||
      (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts'));
    return isTemplateSource ? [path] : [];
  });
}

interface TemplateSource {
  text: string;
  /** Zero-based file line where the template text starts. */
  lineOffset: number;
}

/** Inline `template:` strings from `@Component({...})` decorators. */
function inlineTemplates(path: string): TemplateSource[] {
  const source = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
  );
  const templates: TemplateSource[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isDecorator(node) &&
      ts.isCallExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'Component'
    ) {
      const [config] = node.expression.arguments;
      if (config && ts.isObjectLiteralExpression(config)) {
        for (const prop of config.properties) {
          if (
            !ts.isPropertyAssignment(prop) ||
            !ts.isIdentifier(prop.name) ||
            prop.name.text !== 'template'
          ) {
            continue;
          }
          if (!ts.isStringLiteralLike(prop.initializer)) {
            // An interpolated or computed template could hide a @defer block.
            throw new Error(
              `${path}: cannot scan a non-literal inline template; use a plain string or templateUrl`,
            );
          }
          templates.push({
            text: prop.initializer.text,
            lineOffset: source.getLineAndCharacterOfPosition(
              prop.initializer.getStart(source),
            ).line,
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return templates;
}

class ElementNameCollector extends TmplAstRecursiveVisitor {
  readonly names: string[] = [];

  override visitElement(element: TmplAstElement): void {
    this.names.push(element.name);
    super.visitElement(element);
  }
}

class DeferBlockCollector extends TmplAstRecursiveVisitor {
  readonly blocks: TmplAstDeferredBlock[] = [];

  override visitDeferredBlock(deferred: TmplAstDeferredBlock): void {
    this.blocks.push(deferred);
    super.visitDeferredBlock(deferred);
  }
}

function deferBlocksIn(template: string, url: string): TmplAstDeferredBlock[] {
  const parsed = parseTemplate(template, url);
  if (parsed.errors) {
    throw new Error(
      `${url} failed to parse: ${parsed.errors.map((e) => e.msg).join('; ')}`,
    );
  }
  const collector = new DeferBlockCollector();
  for (const node of parsed.nodes) node.visit(collector);
  return collector.blocks;
}

describe('@defer blocks', () => {
  const blocks = listSourceFiles(appDir).flatMap((path) => {
    const url = relative(appDir, path);
    const templates: TemplateSource[] = path.endsWith('.html')
      ? [{text: readFileSync(path, 'utf8'), lineOffset: 0}]
      : inlineTemplates(path);
    return templates.flatMap(({text, lineOffset}) =>
      deferBlocksIn(text, url).map((block) => ({
        location: `${url}:${lineOffset + block.sourceSpan.start.line + 1}`,
        hasError: block.error !== null,
        reports: (() => {
          if (!block.error) return false;
          const collector = new ElementNameCollector();
          for (const node of block.error.children) node.visit(collector);
          return collector.names.includes(REPORTER_SELECTOR);
        })(),
      })),
    );
  });

  it('finds the known blocks (guards against the scan silently matching nothing)', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(5);
  });

  it('all declare an @error branch so a failed chunk load cannot throw NG0750', () => {
    const missing = blocks
      .filter((block) => !block.hasError)
      .map((block) => block.location);
    expect(missing).toEqual([]);
  });

  it(`all render <${REPORTER_SELECTOR}> in @error so the failure reaches Sentry`, () => {
    const unreported = blocks
      .filter((block) => block.hasError && !block.reports)
      .map((block) => block.location);
    expect(unreported).toEqual([]);
  });
});
