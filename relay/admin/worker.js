// The admin page's own address, for a relay without a domain. On workers.dev a tunnel's page has the relay's address, so a page there
// could act as whoever is signed in; here it can't. It only passes requests on, to an entrance of the relay that has no other way in.
export default { fetch: (req, env) => env.RELAY.fetch(req) }
