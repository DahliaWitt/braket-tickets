import {
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  type Event as RouterEvent,
} from '@angular/router';

export function isNavigationTerminalEvent(
  event: RouterEvent,
): event is
  NavigationEnd | NavigationCancel | NavigationError | NavigationSkipped {
  return (
    event instanceof NavigationEnd ||
    event instanceof NavigationError ||
    event instanceof NavigationSkipped ||
    (event instanceof NavigationCancel &&
      event.code !== NavigationCancellationCode.Redirect &&
      event.code !== NavigationCancellationCode.SupersededByNewNavigation)
  );
}
