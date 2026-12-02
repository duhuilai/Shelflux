const seen = []
function emitProgress(...args) { seen.push(['progress', ...args]) }
function emitDirChanged(...args) { seen.push(['dir', ...args]) }
module.exports = { emitProgress, emitDirChanged, __seen: seen }
