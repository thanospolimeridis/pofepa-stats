/* Letting go of a page a suite has finished with.
 *
 * Each page a suite opens runs in a node:vm context of its own. The engine does
 * not free such a context when the suite drops it: what the long-lived suite
 * code has learnt about the page's objects keeps the context alive for the rest
 * of the run, and with it everything the context can still reach. Through the
 * suite's stand-ins it reaches the page's own functions, and through those the
 * data the page read. For the offline edition that is the whole archive, several
 * hundred megabytes a page, so a suite that draws it a few times runs into the
 * memory limit of the check run.
 *
 * So a page is closed once nothing more is asked of it. close() empties the
 * objects in which the stand-ins keep the page's functions (the handlers it
 * registered), and waits() hands the page a setTimeout whose pending waits can
 * be dropped, since a wait that has not run holds the page's function too. The
 * page keeps everything else, so work it still has under way ends quietly; the
 * bare context may linger, the archive it read does not. */
function waits() {
  const pending = new Set();
  return {
    setTimeout(callback, ms, ...rest) {
      const timer = setTimeout(() => { pending.delete(timer); callback(...rest); }, ms);
      pending.add(timer);
      return timer;
    },
    clearTimeout(timer) { pending.delete(timer); clearTimeout(timer); },
    clear() { for (const timer of pending) clearTimeout(timer); pending.clear(); },
  };
}

function close(...held) {
  for (const object of held) for (const key of Object.keys(object)) delete object[key];
}

module.exports = {waits, close};
