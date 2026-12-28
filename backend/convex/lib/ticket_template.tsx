// 'use node' marks this module Node-only so the Convex deploy-time analyzer
// skips V8 bundling of @react-pdf/renderer → yoga-layout (uses import.meta).
// All importers must also be 'use node'. Same pattern as lib/stripe_node.ts.
'use node';

import {
  Document,
  Font,
  Image,
  Page,
  StyleSheet,
  Text,
  View,
  pdf,
} from '@react-pdf/renderer';
import * as fontkit from 'fontkit';
import {SYNE_800_BASE64} from './fonts/syne_800';
import {UNCUT_SANS_400_BASE64} from './fonts/uncut_sans_400';
import {SPACE_MONO_700_BASE64} from './fonts/space_mono_700';
import {EVENT_DATE_TIME_ZONE} from './timezone';

export interface TicketPdfData {
  eventTitle: string;
  promoterName: string;
  attendeeName: string;
  eventDate: number;
  ticketId: string;
  qrCodeDataUrl: string;
  location?: string;
}

Font.register({
  family: 'Syne',
  fonts: [{src: `data:font/ttf;base64,${SYNE_800_BASE64}`, fontWeight: 800}],
});

Font.register({
  family: 'Uncut Sans',
  fonts: [
    {src: `data:font/ttf;base64,${UNCUT_SANS_400_BASE64}`, fontWeight: 400},
  ],
});

Font.register({
  family: 'Space Mono',
  fonts: [
    {src: `data:font/ttf;base64,${SPACE_MONO_700_BASE64}`, fontWeight: 700},
  ],
});

Font.registerHyphenationCallback((word) => [word]);

// Ink on white. The PDF is printed on paper or opened on a phone in a dark
// room, so it doesn't follow the web theme.
const COLOR_INK = '#000000';
const PAGE_W = 595.28;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;
const QR_SIZE = 350;
const DISPLAY_TRACKING_EM = -0.035;
const DISPLAY_LINE_HEIGHT = 0.96;

export function formatTicketDateParts(ts: number): {
  date: string;
  time: string;
} {
  const d = new Date(ts);
  const date = d.toLocaleDateString('en-US', {
    timeZone: EVENT_DATE_TIME_ZONE,
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  });
  const time = d.toLocaleTimeString('en-US', {
    timeZone: EVENT_DATE_TIME_ZONE,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  return {date, time};
}

function shortTicketCode(id: string): string {
  const clean = id.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.slice(-8);
}

const DISPLAY_FONT = fontkit.create(Buffer.from(SYNE_800_BASE64, 'base64'));

/** Width of `text` in Syne 800 at 1pt, including display tracking. */
function measureDisplayWidth(text: string): number {
  // fontkit's create() returns Font | FontCollection at the type level; for a
  // single-face TTF buffer it is always Font, so the layout call is safe.
  const font = DISPLAY_FONT as Extract<typeof DISPLAY_FONT, {layout: unknown}>;
  const advance = font.layout(text).advanceWidth / font.unitsPerEm;
  return advance + Math.max(0, text.length - 1) * DISPLAY_TRACKING_EM;
}

/** Wrap words into at most `lineCount` lines, keeping the widest line short. */
function balanceLines(words: string[], lineCount: number): string[] {
  const widths = words.map(measureDisplayWidth);
  const space = measureDisplayWidth('n n') - measureDisplayWidth('nn');

  const wrap = (limit: number): string[] => {
    const lines: string[] = [];
    let width = Infinity;
    words.forEach((word, i) => {
      const extended = width + space + widths[i];
      if (extended <= limit) {
        lines[lines.length - 1] += ` ${word}`;
        width = extended;
      } else {
        lines.push(word);
        width = widths[i];
      }
    });
    return lines;
  };

  let low = Math.max(...widths);
  let high = widths.reduce((sum, w) => sum + w + space, 0);
  for (let i = 0; i < 20; i++) {
    const mid = (low + high) / 2;
    if (wrap(mid).length <= lineCount) high = mid;
    else low = mid;
  }
  return wrap(high);
}

interface DisplayFit {
  lines: string[];
  fontSize: number;
}

/**
 * Set text as large as the column allows. Prefers fewer lines unless another
 * line makes the type noticeably bigger.
 */
function fitDisplayText(
  text: string,
  limits: {maxLines: number; maxFontSize: number; maxHeight: number},
): DisplayFit {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return {lines: [], fontSize: limits.maxFontSize};

  const fits = Array.from({length: limits.maxLines}, (_, i) => {
    const lines = balanceLines(words, i + 1);
    const widest = Math.max(...lines.map(measureDisplayWidth));
    const fontSize = Math.min(
      limits.maxFontSize,
      // 1pt of slack so the PDF layout never re-wraps a fitted line.
      (CONTENT_W - 1) / widest,
      limits.maxHeight / (lines.length * DISPLAY_LINE_HEIGHT),
    );
    return {lines, fontSize};
  });
  const largest = Math.max(...fits.map((fit) => fit.fontSize));
  return fits.find((fit) => fit.fontSize >= largest * 0.85) ?? fits[0];
}

const s = StyleSheet.create({
  page: {
    backgroundColor: '#FFFFFF',
    padding: MARGIN,
    fontFamily: 'Uncut Sans',
    fontWeight: 400,
    fontSize: 17,
    color: COLOR_INK,
  },
  dateRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    fontFamily: 'Space Mono',
    fontWeight: 700,
    fontSize: 15,
    marginBottom: 34,
  },
  display: {
    fontFamily: 'Syne',
    fontWeight: 800,
    lineHeight: DISPLAY_LINE_HEIGHT,
  },
  promoter: {
    marginTop: 12,
    maxLines: 1,
    textOverflow: 'ellipsis',
  },
  // Pinned to the bottom so the QR code sits in the same place on every ticket.
  holder: {
    marginTop: 'auto',
  },
  location: {
    marginTop: 8,
    lineHeight: 1.25,
    maxLines: 3,
    textOverflow: 'ellipsis',
  },
  qrImage: {
    width: QR_SIZE,
    height: QR_SIZE,
    marginTop: 8,
    // The image carries a one-module white margin; pull it out so the code
    // itself lines up with the text.
    marginLeft: -QR_SIZE / 31,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: 8,
    fontFamily: 'Space Mono',
    fontWeight: 700,
    fontSize: 13,
  },
});

function DisplayText({fit}: {fit: DisplayFit}) {
  return fit.lines.map((line, i) => (
    <Text
      key={i}
      style={[
        s.display,
        {
          fontSize: fit.fontSize,
          letterSpacing: fit.fontSize * DISPLAY_TRACKING_EM,
        },
      ]}
    >
      {line}
    </Text>
  ));
}

function TicketPage({data}: {data: TicketPdfData}) {
  const title = fitDisplayText(data.eventTitle.toUpperCase(), {
    maxLines: 6,
    maxFontSize: 110,
    maxHeight: 140,
  });
  const attendee = fitDisplayText(data.attendeeName, {
    maxLines: 2,
    maxFontSize: 40,
    maxHeight: 60,
  });
  const {date, time} = formatTicketDateParts(data.eventDate);

  return (
    <Page size="A4" style={s.page}>
      <View style={s.dateRow}>
        <Text>{date}</Text>
        <Text>{time}</Text>
      </View>
      <DisplayText fit={title} />
      <Text style={s.promoter}>{data.promoterName}</Text>

      <View style={s.holder}>
        <DisplayText fit={attendee} />
        {data.location ? <Text style={s.location}>{data.location}</Text> : null}
        <Image src={data.qrCodeDataUrl} style={s.qrImage} />
        <View style={s.footer}>
          <Text>{shortTicketCode(data.ticketId)}</Text>
          <Text>Braket Tickets</Text>
        </View>
      </View>
    </Page>
  );
}

function TicketDocument({tickets}: {tickets: TicketPdfData[]}) {
  return (
    <Document>
      {tickets.map((t) => (
        <TicketPage key={t.ticketId} data={t} />
      ))}
    </Document>
  );
}

async function renderToBase64DataUrl(
  tickets: TicketPdfData[],
): Promise<string> {
  const instance = pdf(<TicketDocument tickets={tickets} />);
  const result = await instance.toBuffer();
  const buffer = Buffer.isBuffer(result)
    ? result
    : await streamToBuffer(result);
  return `data:application/pdf;base64,${buffer.toString('base64')}`;
}

async function streamToBuffer(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

export async function createTicketPdf(data: TicketPdfData): Promise<string> {
  return renderToBase64DataUrl([data]);
}

export async function createTicketBundlePdf(
  tickets: TicketPdfData[],
): Promise<string> {
  return renderToBase64DataUrl(tickets);
}
