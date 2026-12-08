// Calling an extension's tool.
//
// A TOOL'S ARGUMENTS ARE DATA, AND THEY TRAVEL BESIDE THE COMMAND. Writing the object into
// the line is refused outright: the line is split into words before anything reads it, so
// the quotes that make it JSON are eaten on the way in and the peer receives something
// else. The forms that work:
//
//   call <h> <tool>              args: [{…}]      one object: the arguments
//   call <h> <tool> $F           vars: {F: {…}}   named, for one table serving several calls
//   call <h> <tool>              vars: {…}        implicit: no $ means the table IS the frame
//
// `create ext` takes the same rule for a whole document: `--template $1` with
// `args: ["…toml…"]`. Neither has an inline spelling, and there is no fallback here for a
// build that did: this package targets one termcp grammar, the current one. An older
// daemon is answered with its own refusal, which names the form it does want — one turn to
// learn, and no shim to carry.

/**
 * Call one tool on an extension channel.
 *
 * @param {(cmd: string, extra?: object) => Promise<string>} term  the probe's own helper
 * @param {string} handle
 * @param {string} tool
 * @param {object} [args]  the tool's arguments; omitted means no payload at all
 * @returns {Promise<string>} the reply text
 */
export async function callTool(term, handle, tool, args) {
  const line = `call ${handle} ${tool}`
  return args === undefined ? term(line) : term(line, { args: [args] })
}
