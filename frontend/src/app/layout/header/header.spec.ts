import '../../../test-setup';
import {type ComponentFixture, TestBed} from '@angular/core/testing';
import {TestbedHarnessEnvironment} from '@angular/cdk/testing/testbed';
import {provideRouter} from '@angular/router';
import {HeaderComponent, type NavItem} from './header';
import {HeaderHarness} from './header.harness';

describe('HeaderComponent', () => {
  let component: HeaderComponent;
  let fixture: ComponentFixture<HeaderComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [HeaderComponent],
      providers: [provideRouter([])],
    }).compileComponents();

    fixture = TestBed.createComponent(HeaderComponent);
    component = fixture.componentInstance;
    await fixture.whenStable();
  });

  it('skips to the page content without following the link', async () => {
    const main = document.body.appendChild(document.createElement('main'));
    let followed: boolean | undefined;
    const watch = (event: Event) => {
      followed = !event.defaultPrevented;
      event.preventDefault();
    };
    document.addEventListener('click', watch);
    try {
      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        HeaderHarness,
      );
      expect(await harness.getSkipLinkText()).toContain('Skip to main content');
      await harness.clickSkipLink();
      expect(followed).toBe(false);
      expect(document.activeElement).toBe(main);
      expect(main.style.outline).toBe('');
    } finally {
      document.removeEventListener('click', watch);
      main.remove();
    }
  });

  describe('focus restoration (BRA-341)', () => {
    const navItems: NavItem[] = [{label: 'Events', routerLink: '/events'}];
    let harness: HeaderHarness;

    beforeEach(async () => {
      fixture.componentRef.setInput('navItems', navItems);
      await fixture.whenStable();
      harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        HeaderHarness,
      );
    });

    it('should restore focus to hamburger button when menu is closed', async () => {
      component.toggleMobileMenu();
      await fixture.whenStable();

      component.closeMobileMenu();
      await fixture.whenStable();

      expect(await harness.isMenuToggleFocused()).toBe(true);
    });

    it('should not steal focus when menu is already closed', async () => {
      // menu is closed (default state) — Escape should be a no-op
      component.closeMobileMenu();
      await fixture.whenStable();

      expect(await harness.isMenuToggleFocused()).toBe(false);
    });
  });

  describe('scroll lock (BRA-380)', () => {
    const navItems: NavItem[] = [{label: 'Events', routerLink: '/events'}];

    beforeEach(async () => {
      fixture.componentRef.setInput('navItems', navItems);
      await fixture.whenStable();
    });

    afterEach(() => {
      document.body.style.overflow = '';
    });

    it('should unlock body scroll when mobile menu closes', async () => {
      component.toggleMobileMenu();
      await fixture.whenStable();

      component.closeMobileMenu();
      await fixture.whenStable();

      expect(document.body.style.overflow).toBe('');
    });

    it('should restore body scroll on component destroy', async () => {
      component.toggleMobileMenu();
      await fixture.whenStable();
      expect(document.body.style.overflow).toBe('hidden');

      fixture.destroy();

      expect(document.body.style.overflow).toBe('');
    });
  });

  describe('focus trap fix (BRA-337)', () => {
    const navItems: NavItem[] = [
      {label: 'Events', routerLink: '/events'},
      {label: 'About', routerLink: '/about'},
    ];

    beforeEach(async () => {
      fixture.componentRef.setInput('navItems', navItems);
      await fixture.whenStable();
    });

    it('mobile nav should not have tabindex="0" on the nav container', async () => {
      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        HeaderHarness,
      );
      expect(await harness.getMobileNavTabindex()).toBeNull();
    });

    it('mobile nav should have inert attribute when menu is closed', async () => {
      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        HeaderHarness,
      );
      expect(await harness.isMobileNavInert()).toBe(true);
    });

    it('mobile nav should not have inert attribute when menu is open', async () => {
      component.toggleMobileMenu();
      await fixture.whenStable();
      const harness = await TestbedHarnessEnvironment.harnessForFixture(
        fixture,
        HeaderHarness,
      );
      expect(await harness.isMobileNavInert()).toBe(false);
    });
  });
});
