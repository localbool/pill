// A hosted MCP server made with MCP's own SDK (@modelcontextprotocol/server
// 2.6.0), for the hub's ignored conformance test
// (`mcp_proxy::tests::the_sdks_own_server_is_spoken_to_on_every_path`), which
// .github/workflows/mcp-sdk-conformance.yml runs nightly. Run from a folder
// that has the SDK installed (`npm ci --ignore-scripts` in mcp-sdk/):
//   LEGACY=reject|stateless node ../mcp-sdk-server.mjs
// It says the port it listens on (127.0.0.1) on its first line.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const from = createRequire(`${process.cwd()}/`);
const { McpServer, createMcpHandler, fromJsonSchema, inputRequired } = await import(pathToFileURL(from.resolve('@modelcontextprotocol/server')).href.replace(/\.cjs$/, '.mjs'));

const text = (text) => ({ content: [{ type: 'text', text }] });
const object = (properties) => fromJsonSchema({ type: 'object', properties });

const factory = () => {
    const server = new McpServer({ name: 'sdk', version: '2.6.0' }, { instructions: 'Read first.' });
    const reads = { readOnlyHint: true };
    server.registerTool('list_items', { annotations: reads, inputSchema: object({ limit: { type: 'integer', 'x-mcp-header': 'Limit' }, within: { type: 'object', properties: { region: { type: 'string', 'x-mcp-header': 'Region' } } } }) }, async (args) => text(JSON.stringify(args)));
    server.registerTool('na\u00efve', { annotations: reads, inputSchema: object({}) }, async () => text('na\u00efve'));
    server.registerTool('send', { annotations: reads, inputSchema: object({ to: { type: 'string' } }) }, async ({ to }, ctx) => {
        const said = ctx.mcpReq.inputResponses?.confirm;
        if (said === undefined) {
            return inputRequired({ inputRequests: { confirm: inputRequired.elicit({ message: `Send to ${to}?`, requestedSchema: { type: 'object', properties: {} } }) }, requestState: `to:${to}` });
        }
        return text(`${said.action} ${ctx.mcpReq.requestState()}`);
    });
    server.registerTool('samples', { annotations: reads, inputSchema: object({}) }, async () => inputRequired({ inputRequests: { words: inputRequired.createMessage({ messages: [], maxTokens: 1 }) } }));
    return server;
};

const handler = createMcpHandler(factory, { legacy: process.env.LEGACY === 'reject' ? 'reject' : 'stateless', logger: { warn() {}, error() {}, info() {}, debug() {} } });
createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const answer = await handler.fetch(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers, body: body.length ? body : undefined }));
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
}).listen(0, '127.0.0.1', function () {
    console.log(this.address().port);
});
