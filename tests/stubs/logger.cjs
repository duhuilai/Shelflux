module.exports = { log: (...a)=>{ if(process.env.TUNNEL_TEST_VERBOSE) console.log('[log]',...a.map(x=>x instanceof Error?x.message:x)) } }
