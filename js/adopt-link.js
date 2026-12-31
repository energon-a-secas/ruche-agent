// The link an agent hands its person: console.html#adopt=<the agent's secret>. A fragment is never
// sent to a server. This module is the first script of console.html and takes the secret out of the
// address as it loads, whatever it holds, so no script after it finds the secret there: the report
// link in the footer, for one, carries the address of the page.
const ADOPT = '#adopt=';
export const isAdoptLink = () => location.hash.startsWith(ADOPT);

function read() {
  if (!isAdoptLink()) return null;
  let secret = location.hash.slice(ADOPT.length);
  history.replaceState(null, '', location.pathname + location.search);
  try {
    secret = decodeURIComponent(secret);
  } catch {
    // A secret may hold a bare percent sign: then it was not encoded.
  }
  // What the service takes for a secret: 16 to 128 characters, whichever they are.
  return secret.length >= 16 && secret.length <= 128 ? secret : '';
}

let held = read();

/** The secret, once. Null when there is no such link, and '' when the link is cut short. */
export function takeAdoptSecret() {
  const secret = held ?? read();
  held = null;
  return secret;
}
