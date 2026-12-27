import { platformHost } from './platform-host';

/** The next finger to lift, once the whole release is through; false when its touch was taken away. */
const fingerLifted = (): Promise<boolean> =>
  new Promise(resolve => {
    const ends = ['pointerup', 'pointercancel'];
    const settle = (event: Event): void => {
      for (const type of ends) window.removeEventListener(type, settle, true);
      // A step later: `touchend`, where some browsers give their leave, follows `pointerup`.
      setTimeout(() => resolve(event.type === 'pointerup'));
    };
    for (const type of ends) window.addEventListener(type, settle, true);
  });

/**
 * Settles when a tab may open. A browser lets a page open one just after a press: a mouse's counts
 * from the button going down, a finger's from it lifting. So a call from a touch's `pressed` waits
 * for the finger to lift; from a `click`, or a mouse, there is nothing to wait for. False for a
 * touch the browser took away (a swipe from the edge of the screen): that was no press.
 */
export async function tabMayOpen(): Promise<boolean> {
  const waits = platformHost.current?.pressing && navigator.userActivation?.isActive === false;
  return waits ? fingerLifted() : true;
}

/**
 * Open `url` in a tab of its own, which cannot reach back into the game. False when the browser
 * opened none: outside a press, or in a frame that may open no tabs.
 */
export function openTab(url: string): boolean {
  let tab: Window | null = null;
  try {
    // Not `noopener`: with it `open` answers null whatever happened.
    tab = window.open(url, '_blank');
  } catch {
    // Firefox throws where a frame may open no tab; Chrome and Safari answer null.
  }
  if (!tab) return false;
  try {
    tab.opener = null;
  } catch {
    // A page already loaded elsewhere: it is open all the same.
  }
  return true;
}
