// Two-step confirmations: a control that arms on the first press and acts on the second. Every
// one in the console reads its second press through this gate, so they all tell a second decision
// from a slip the same way: Revoke (keys.js), Delete for good and Delete my owner account
// (data.js), and Publish anyway over the leak warning (findings.js).

export const quiet = {
  // A press this soon after arming is not a second decision: nobody has read the armed label yet.
  ms: 600,
  // The page's clock, in milliseconds. The tests put their own here.
  now: () => performance.now(),
};

// When a press happened. Its event carries the time it was made, which is earlier than the moment
// its handler runs when the page was busy; that time is used when it is on the page's clock.
function pressedAt(event) {
  const now = quiet.now();
  const at = event?.timeStamp;
  return typeof at === 'number' && at > 0 && at <= now && now - at < 10000 ? at : now;
}

/**
 * The gate of one two-step control. `mark` carries data-armed="1" while the control is armed: the
 * button itself, or the warning that holds the confirming button.
 */
export function twoStep(mark) {
  let armedAt = null;
  return {
    get armed() { return armedAt !== null; },
    arm() {
      armedAt = quiet.now();
      mark.dataset.armed = '1';
    },
    disarm() {
      armedAt = null;
      delete mark.dataset.armed;
    },
    /**
     * Whether this press is the second decision. It is not when the control is not armed, when it
     * is a later click of a double or triple click (a click count above one), or when it comes,
     * from the mouse or the keyboard, less than quiet.ms after the control was armed.
     */
    confirms(event) {
      if (armedAt === null || event?.detail > 1) return false;
      return pressedAt(event) - armedAt >= quiet.ms;
    },
  };
}

/** A key held down repeats, and a repeat is never a press: Enter clicks a button on each keydown. */
export function ignoreRepeats(button) {
  button.addEventListener('keydown', (event) => { if (event.repeat) event.preventDefault(); });
}
