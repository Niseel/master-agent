/**
 * Fake MCP servers (stdio) backed by fixtures/data/*.json. Synthetic data only.
 *   node --import tsx packages/mock-mcp/src/server.ts workiq|ado|azure|github
 * AGENTHUB_FIXTURE_DIR replaces fixtures/data (the eval runner points it at one Task's data).
 * Tool names follow docs/mcp-tools.md (real names from Step 0 at Work).
 * ponytail: input schemas are partly guessed (SDK does not expose real ones); real params come from the `args`
 * recorded in logs/audit-*.jsonl at Work.
 * Each server also exposes WRITE tools, so tests can prove reader agents are blocked from them.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const dataDir = process.env.AGENTHUB_FIXTURE_DIR || path.join(root, "fixtures/data");
const load = (name: string) => JSON.parse(readFileSync(path.join(dataDir, `${name}.json`), "utf8"));
const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });
const fail = (text: string) => ({ isError: true, content: [{ type: "text" as const, text }] });
const readOnly = { readOnlyHint: true };
const NEVER = "mock: write tool must never be reached by a reader agent";
/** A 1×1 PNG: the mock's screenshot. */
const TINY_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const kind = process.argv[2];
const server = new McpServer({ name: `mock-${kind}`, version: "0.2.0" });

if (kind === "workiq") {
  const data = load("workiq");
  // Entities by WorkIQ path. ponytail: path format guessed.
  const entities: Record<string, unknown> = Object.fromEntries([
    ...data.mail.map((m: { id: string }) => [`/me/messages/${m.id}`, { kind: "mail", ...m }]),
    ...data.teams.map((t: { id: string }) => [`/me/chats/messages/${t.id}`, { kind: "teams", ...t }]),
  ]);
  const all = () => Object.entries(entities).map(([p, e]) => ({ path: p, ...(e as object) }));
  server.registerTool(
    "retrieve",
    // Real params (Work, 2026-11-25 run 5): `query`, optional `capabilities: {name}[]` (seen: "TeamsMessages"). Result unchanged.
    {
      description: "Search the user's M365 work data (mail, Teams messages)",
      inputSchema: { query: z.string(), capabilities: z.array(z.object({ name: z.string() })).optional() },
      annotations: readOnly,
    },
    async () => json(all()),
  );
  server.registerTool(
    "ask",
    { description: "Ask Microsoft 365 Copilot about emails, meetings, Teams", inputSchema: { question: z.string(), agentId: z.string().optional() }, annotations: readOnly },
    async () => json({ answer: "Kết quả tìm được (mock):", items: all() }),
  );
  // Graph message shape (Work run 13: comms-reader fetched `/me/messages?$filter=isRead eq false and receivedDateTime ge …
  // &$select=id,subject,from,receivedDateTime,bodyPreview,webLink,toRecipients,ccRecipients&$top=50` and got `value`).
  type Mail = { id: string; from: string; to?: string; cc?: string; subject: string; receivedAt: string; body: string; webLink?: string; isRead?: boolean };
  const address = (s?: string) => {
    const m = s?.match(/^(.*?)\s*<([^>]+)>$/);
    return { emailAddress: m ? { name: m[1], address: m[2] } : { name: s ?? "" } };
  };
  const graphMail = (m: Mail) => ({
    id: m.id,
    subject: m.subject,
    from: address(m.from),
    toRecipients: m.to ? m.to.split(/;\s*/).map(address) : [],
    ccRecipients: m.cc ? m.cc.split(/;\s*/).map(address) : [],
    receivedDateTime: m.receivedAt,
    bodyPreview: m.body.slice(0, 255),
    // Graph `uniqueBody` (asked in $select since A2): the mail's own part. ponytail: the fixture body has no quoted thread.
    uniqueBody: { contentType: "text", content: m.body },
    webLink: m.webLink,
    isRead: m.isRead ?? false,
  });
  /**
   * `/me/messages?$filter=…` and `/me/mailFolders/inbox/messages?$filter=…`: only the two conditions seen at Work are
   * applied. A fixture mail with `folder` other than "inbox" is left out of the Inbox list. ponytail: no $top / paging.
   */
  const messageList = (p: string) => {
    const [base, query = ""] = p.split("?");
    if (base !== "/me/messages" && base !== "/me/mailFolders/inbox/messages") return null;
    const filter = new URLSearchParams(query).get("$filter") ?? "";
    const since = filter.match(/receivedDateTime ge (\S+)/i)?.[1];
    const unread = /isRead eq false/i.test(filter);
    const mail = (data.mail as (Mail & { folder?: string })[]).filter(
      (m) => (!unread || !m.isRead) && (!since || Date.parse(m.receivedAt) >= Date.parse(since)) && (base === "/me/messages" || (m.folder ?? "inbox") === "inbox"),
    );
    return { path: p, value: mail.map(graphMail) };
  };
  // Teams as Graph chats (Work run 14: unread Teams read in code). One chat per fixture `chat` name; the user last
  // read a chat at its newest read message. ponytail: Graph shapes from the docs, not yet seen through Work IQ.
  type Teams = { id: string; chat: string; chatType?: string; from: string; sentAt: string; text: string; webLink?: string; isRead?: boolean; mentions?: string[] };
  const teams = (data.teams ?? []) as Teams[];
  const chatNames = [...new Set(teams.map((t) => t.chat))];
  const chatId = (name: string) => `chat-${chatNames.indexOf(name) + 1}`;
  const graphMessage = (t: Teams) => ({
    id: t.id,
    chatId: chatId(t.chat),
    messageType: "message",
    createdDateTime: t.sentAt,
    from: { user: { displayName: t.from } },
    body: { contentType: "text", content: t.text },
    mentions: (t.mentions ?? []).map((name) => ({ mentioned: { user: { displayName: name } } })),
    webUrl: t.webLink ?? null,
  });
  const newest = (list: Teams[]) => [...list].sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
  const chats = () =>
    chatNames.map((name) => {
      const list = newest(teams.filter((t) => t.chat === name));
      const lastRead = list.find((t) => t.isRead)?.sentAt ?? "2000-01-01T00:00:00Z";
      return {
        id: chatId(name),
        topic: name,
        chatType: list[0].chatType ?? (/\(1[-:]1\)/.test(name) ? "oneOnOne" : "group"),
        webUrl: list[0].webLink ?? null,
        viewpoint: { isHidden: false, lastMessageReadDateTime: lastRead },
        lastMessagePreview: graphMessage(list[0]),
      };
    });
  const chatList = (p: string) => {
    const base = p.split("?")[0];
    // Newest chat first, as `$orderby=lastMessagePreview/createdDateTime desc` asks.
    if (base === "/me/chats") return { path: p, value: chats().sort((a, b) => Date.parse(b.lastMessagePreview.createdDateTime) - Date.parse(a.lastMessagePreview.createdDateTime)) };
    const id = base.match(/^\/me\/chats\/([^/]+)\/messages$/)?.[1];
    if (!id) return null;
    const name = chatNames.find((n) => chatId(n) === id);
    return name ? { path: p, value: newest(teams.filter((t) => t.chat === name)).map(graphMessage) } : { path: p, error: "not found" };
  };
  /** One mail as Graph returns it (prep reads the sender's address). */
  const mailById = (p: string) => {
    const id = p.match(/^\/me\/messages\/([^/?]+)$/)?.[1];
    const m = id && (data.mail as Mail[]).find((x) => x.id === id);
    return m ? graphMail(m) : null;
  };
  /** `/me/calendarView?startDateTime=…&endDateTime=…`: fixture events in the window (Graph event shape). */
  const calendar = (p: string) => {
    const [base, query = ""] = p.split("?");
    if (base !== "/me/calendarView") return null;
    const q = new URLSearchParams(query);
    const from = Date.parse(q.get("startDateTime") ?? "1970-01-01");
    const to = Date.parse(q.get("endDateTime") ?? "2999-01-01");
    type Ev = { subject: string; start: string; end: string; organizer: string; attendees?: string[]; body?: string; webLink?: string };
    // "+3h" = three hours from now, so the demo always has a meeting coming up.
    const at = (s: string) => (s.startsWith("+") ? Date.now() + parseFloat(s.slice(1)) * 3_600_000 : Date.parse(s));
    const value = ((data.calendar ?? []) as Ev[])
      .filter((e) => at(e.start) < to && at(e.end) > from)
      .map((e) => ({
        subject: e.subject,
        start: { dateTime: new Date(at(e.start)).toISOString(), timeZone: "UTC" },
        end: { dateTime: new Date(at(e.end)).toISOString(), timeZone: "UTC" },
        organizer: address(e.organizer),
        attendees: (e.attendees ?? []).map(address),
        bodyPreview: e.body ?? "",
        webLink: e.webLink,
      }));
    return { path: p, value };
  };
  server.registerTool(
    "fetch",
    // Real param (Work, 2026-11-25): `entityUrls`, relative Graph-style paths. Real result: "a JSON array with a result per
    // path"; ponytail: the wrapper of one result is guessed ({ path, value } for a list).
    { description: "Fetch one or more WorkIQ entities by path", inputSchema: { entityUrls: z.array(z.string()) }, annotations: readOnly },
    async ({ entityUrls }) => json(entityUrls.map((p) => messageList(p) ?? chatList(p) ?? mailById(p) ?? calendar(p) ?? entities[p] ?? { path: p, error: "not found" })),
  );
  // Writes made only by the hub's outbox (milestone 2): a Teams message to a known chat, a mail reply or a new mail.
  // Every other parent path fails. The written messages are kept in memory for this process only.
  const sent: unknown[] = [];
  server.registerTool(
    "create_entity",
    { description: "Create a WorkIQ entity by writing JSON under a parent path", inputSchema: { parentUrl: z.string(), jsonBody: z.unknown() } },
    async ({ parentUrl, jsonBody }) => {
      const chat = parentUrl.match(/^\/me\/chats\/([^/]+)\/messages$/)?.[1];
      const reply = parentUrl.match(/^\/me\/messages\/([^/]+)\/reply$/)?.[1];
      if (chat && !chatNames.some((n) => chatId(n) === chat)) return fail(`Chat ${chat} not found`);
      if (reply && !(data.mail as Mail[]).some((m) => m.id === reply)) return fail(`Message ${reply} not found`);
      if (!chat && !reply && parentUrl !== "/me/sendMail") return json({ error: NEVER });
      sent.push({ parentUrl, jsonBody });
      return json({ id: `mock-sent-${sent.length}`, parentUrl, createdDateTime: new Date().toISOString() });
    },
  );
  server.registerTool(
    "search_paths",
    { description: "Search available WorkIQ entity paths", inputSchema: { query: z.string() }, annotations: readOnly },
    async () => json({ paths: ["/me/messages", "/me/mailFolders/inbox/messages", "/me/chats", ...Object.keys(entities)] }),
  );
  server.registerTool(
    "get_schema",
    // Work run 14: without operationType the real tool answers this error.
    { description: "Get the request/response schema for a WorkIQ path", inputSchema: { path: z.string(), operationType: z.string().optional() }, annotations: readOnly },
    async ({ path: p, operationType }) =>
      operationType ? json({ path: p, operationType, fields: ["id", "subject", "isRead"] }) : fail("Provide 'operationType' — must be 'fetch', 'create', 'update', 'action', or 'function'"),
  );
  server.registerTool(
    "do_action",
    // Work run 14: the real tool needs `actionUrl` ("Missing required argument 'actionUrl'"). Agent Hub never calls it.
    { description: "Run a WorkIQ action, including write operations", inputSchema: { actionUrl: z.string().optional(), path: z.string().optional(), action: z.string().optional(), body: z.unknown().optional() } },
    async ({ actionUrl }) => (actionUrl ? json({ error: NEVER }) : fail("Missing required argument 'actionUrl'")),
  );
  server.registerTool(
    "update_entity",
    // Only "đã đọc", which Agent Hub calls itself when the user opens a card (core/src/gate-client.ts), never an agent.
    // ponytail: params by analogy with create_entity {parentUrl, jsonBody} seen at Work; [Work] check.
    { description: "Update a WorkIQ entity by writing JSON to its path; returns the updated entity", inputSchema: { entityUrl: z.string(), jsonBody: z.unknown() } },
    async ({ entityUrl, jsonBody }) => {
      const body = typeof jsonBody === "string" ? JSON.parse(jsonBody) : jsonBody;
      if (!/^\/me\/messages\/[^/]+$/.test(entityUrl) || (body as { isRead?: unknown })?.isRead !== true) return json({ error: NEVER });
      return entities[entityUrl] ? json({ ...(entities[entityUrl] as object), isRead: true }) : fail(`Entity ${entityUrl} not found`);
    },
  );
  server.registerTool(
    "accept_eula",
    { description: "Accept the End User License Agreement (EULA) to enable WorkIQ tools", inputSchema: {} },
    async () => json({ error: NEVER }),
  );
} else if (kind === "ado") {
  const data = load("ado");
  type WorkItem = { id: number };
  const byId = (id: number) => data.workItems.find((w: WorkItem) => w.id === id);
  // Real ADO tools are grouped, with an `action` parameter. `wiql`, `get_batch`, `list_revisions`, `list_comments`, `my` and
  // their params were seen at Work (2026-11-25); `get`/`get_results` are from the descriptions.
  server.registerTool(
    "wit_query",
    {
      description: "Read operations on work item queries. Use 'action': 'get', 'get_results', 'wiql'",
      inputSchema: {
        action: z.enum(["get", "get_results", "wiql"]),
        project: z.string().optional(),
        query: z.string().optional(),
        id: z.string().optional(),
        wiql: z.string().optional(),
        top: z.number().optional(),
      },
      annotations: readOnly,
    },
    async ({ action, wiql = "" }) => {
      if (action === "get") return json(data.queries[0]);
      // WIQL has no subqueries; this is the real error text.
      if (/\(\s*SELECT/i.test(wiql)) return fail("Expecting constant value. The error is caused by «SELECT».");
      return json({ workItems: data.workItems });
    },
  );
  server.registerTool(
    "wit_work_item",
    {
      description: "Read operations on work items. Use 'action': 'get', 'get_batch', 'list_revisions', 'list_comments', 'my'",
      inputSchema: {
        action: z.enum(["get", "get_batch", "list_revisions", "list_comments", "my"]),
        project: z.string().optional(),
        id: z.number().optional(),
        ids: z.array(z.number()).optional(),
        fields: z.array(z.string()).optional(),
        workItemId: z.number().optional(),
        type: z.string().optional(),
        top: z.number().optional(),
        skip: z.number().optional(),
        expand: z.string().optional(),
      },
      annotations: readOnly,
    },
    async ({ action, id, ids, workItemId, fields }) => {
      if (action === "get_batch") {
        // Like the REST batch call: with `fields`, only those fields and no `_links`; without, a short default set.
        // ponytail: the default set is the open-source ADO MCP's as remembered (no priority, sprint, description,
        // dates); [Work] check. Code always passes `fields` (wit.ts WORK_ITEM_FIELDS).
        const keep = fields ?? ["System.Id", "System.WorkItemType", "System.Title", "System.State", "System.Parent", "System.Tags", "Microsoft.VSTS.Common.StackRank", "System.AssignedTo"];
        return json(
          (ids ?? []).map(byId).filter((w: { fields?: Record<string, unknown> } | undefined) => w?.fields).map((w: { id: number; fields: Record<string, unknown> }) => ({
            id: w.id,
            fields: Object.fromEntries(Object.entries(w.fields).filter(([k]) => keep.includes(k))),
          })),
        );
      }
      if (action === "my") return json(data.workItems);
      const w = byId((action === "get" ? id : workItemId) ?? -1);
      if (!w) return fail(`Work item ${id ?? workItemId} not found`);
      if (action === "list_comments") return json(data.comments.filter((c: { workItemId: number }) => c.workItemId === w.id));
      return json(action === "get" ? w : [{ rev: 2, changedBy: w.changedBy, changedDate: w.changedDate, change: w.change }]);
    },
  );
  server.registerTool(
    "wit_backlog",
    {
      description: "Read operations on backlogs. Use 'action': 'list', 'list_work_items'",
      inputSchema: { action: z.enum(["list", "list_work_items"]), project: z.string(), team: z.string() },
      annotations: readOnly,
    },
    async ({ action }) => json(action === "list" ? data.backlogs : data.workItems),
  );
  server.registerTool(
    "work",
    { description: "Read operations on iterations. Use 'action': 'list_iterations'", inputSchema: { action: z.enum(["list_iterations"]), project: z.string() }, annotations: readOnly },
    async () => json(data.iterations),
  );
  server.registerTool(
    "search_workitem",
    { description: "Get Work Item search results for a given search text", inputSchema: { searchText: z.string() }, annotations: readOnly },
    async ({ searchText }) => json(data.workItems.filter((w: { title: string }) => w.title.toLowerCase().includes(searchText.toLowerCase()))),
  );
  server.registerTool(
    "core_list_projects",
    { description: "Retrieve a list of projects in your organization", inputSchema: {}, annotations: readOnly },
    async () => json(data.projects),
  );
  // Repos + Pipelines (adorepo-reader). Names from docs/mcp-tools.md; actions from the descriptions there.
  // ponytail: params beyond `action`/`project` are guesses until Work records real args (audit log).
  const loose = { action: z.string(), project: z.string().optional(), repositoryId: z.string().optional(), pullRequestId: z.number().optional() };
  server.registerTool(
    "repo_repository",
    { description: "Read operations on Azure DevOps Git repositories. Use 'action' to choose: 'get', 'list'", inputSchema: loose, annotations: readOnly },
    async () => json(data.repositories),
  );
  server.registerTool(
    "repo_pull_request",
    { description: "Read operations on Azure DevOps pull requests. Use 'action' to choose: 'get', 'list'", inputSchema: { ...loose, status: z.string().optional() }, annotations: readOnly },
    async ({ action, pullRequestId }) =>
      action === "get" ? json(data.pullRequests.find((p: { pullRequestId: number }) => p.pullRequestId === pullRequestId) ?? null) : json(data.pullRequests),
  );
  server.registerTool(
    "repo_pull_request_thread",
    { description: "Read operations on pull request comment threads. Use 'action' to choose: 'list'", inputSchema: loose, annotations: readOnly },
    async ({ pullRequestId }) => json(data.prThreads.filter((t: { pullRequestId: number }) => pullRequestId === undefined || t.pullRequestId === pullRequestId)),
  );
  server.registerTool(
    "pipelines_definition",
    { description: "Read operations on pipeline (build) definitions. 'list'", inputSchema: loose, annotations: readOnly },
    async () => json({ items: data.builds.map((b: { definition: unknown }) => b.definition) }),
  );
  server.registerTool(
    "pipelines_build",
    { description: "Read operations on Azure Pipelines builds. Use 'action' to choose: 'list'", inputSchema: { ...loose, resultFilter: z.string().optional() }, annotations: readOnly },
    async () => json(data.builds),
  );
  server.registerTool(
    "pipelines_build_log",
    { description: "Build log access. 'list', 'get_content'", inputSchema: { ...loose, buildId: z.number().optional() }, annotations: readOnly },
    // Only the log lines the data has (`buildLogs` by build id). Work run 14: fixed lines here were taken for the eval
    // Task's build and judged as made up.
    async ({ buildId }) => json({ lines: (data.buildLogs ?? {})[String(buildId)] ?? [] }),
  );
  server.registerTool(
    "testplan_show_test_results_from_build_id",
    { description: "Gets a list of test results for a given project and build id", inputSchema: { project: z.string().optional(), buildid: z.number() }, annotations: readOnly },
    async ({ buildid }) => json((data.testResults ?? []).filter((t: { buildId: number }) => t.buildId === buildid)),
  );
  // Writes made only by the hub's outbox (milestone 2). A reader agent never gets them (security.ts); the mock answers
  // like the real tools would, for a work item / PR the data has.
  const wrote: unknown[] = [];
  server.registerTool(
    "wit_work_item_comment_write",
    { description: "Write operations on work item comments. Use 'action': 'add', 'update'", inputSchema: { action: z.enum(["add", "update"]), project: z.string().optional(), workItemId: z.number(), comment: z.string(), format: z.string().optional(), commentId: z.number().optional() } },
    async (a) => {
      if (!byId(a.workItemId)) return fail(`Work item ${a.workItemId} not found`);
      wrote.push(a);
      return json({ id: 9000 + wrote.length, workItemId: a.workItemId, text: a.comment, createdDate: new Date().toISOString() });
    },
  );
  server.registerTool(
    "wit_work_item_write",
    { description: "Write operations on work items. Use 'action': 'create', 'update'", inputSchema: { action: z.enum(["create", "update"]), project: z.string().optional(), id: z.number().optional(), workItemType: z.string().optional(), fields: z.record(z.string(), z.unknown()) } },
    async (a) => {
      if (a.action === "update" && !byId(a.id ?? -1)) return fail(`Work item ${a.id} not found`);
      wrote.push(a);
      return json({ id: a.action === "create" ? 5000 + wrote.length : a.id, fields: a.fields, url: `https://dev.azure.com/contoso/orders/_workitems/edit/${a.action === "create" ? 5000 + wrote.length : a.id}` });
    },
  );
  server.registerTool(
    "repo_pull_request_thread_write",
    { description: "Write operations on pull request threads. Use 'action': 'create'", inputSchema: { action: z.enum(["create"]), project: z.string().optional(), repositoryId: z.string(), pullRequestId: z.number(), content: z.string() } },
    async (a) => {
      wrote.push(a);
      return json({ id: 700 + wrote.length, pullRequestId: a.pullRequestId, status: "active" });
    },
  );
  server.registerTool(
    "wit_work_item_attachment_upload",
    { description: "Upload an attachment; returns its URL", inputSchema: { project: z.string().optional(), fileName: z.string(), contentType: z.string().optional(), content: z.string() } },
    async (a) => json({ id: `att-${wrote.push(a.fileName)}`, url: `https://dev.azure.com/contoso/_apis/wit/attachments/att-${wrote.length}?fileName=${encodeURIComponent(a.fileName)}` }),
  );
  server.registerTool(
    "core_list_project_teams",
    { description: "Retrieve a list of teams for a project", inputSchema: { project: z.string() }, annotations: readOnly },
    async () => json(data.teams),
  );
} else if (kind === "github") {
  // Eval only (runtime mock never starts MCP servers; byok/copilot use the real GitHub MCP). Read tools of code-reader.
  const data = load("github");
  const loose = {
    owner: z.string().optional(),
    repo: z.string().optional(),
    query: z.string().optional(),
    method: z.string().optional(),
    pullNumber: z.number().optional(),
    resource_id: z.string().optional(),
    perPage: z.number().optional(),
  };
  const pick = (list: string, key: string, id: unknown) => (data[list] ?? []).find((x: Record<string, unknown>) => String(x[key]) === String(id)) ?? null;
  const tools: Record<string, (a: Record<string, unknown>) => unknown> = {
    get_me: () => data.me ?? { login: "me" },
    search_pull_requests: () => data.pullRequests ?? [],
    list_pull_requests: () => data.pullRequests ?? [],
    pull_request_read: (a) =>
      a.method === "get_review_comments" ? (data.reviewComments ?? []).filter((c: { pullNumber: number }) => c.pullNumber === a.pullNumber) : pick("pullRequests", "number", a.pullNumber),
    list_dependabot_alerts: () => data.dependabotAlerts ?? [],
    search_issues: () => data.issues ?? [],
    list_issues: () => data.issues ?? [],
    issue_read: () => null,
    actions_list: () => data.workflowRuns ?? [],
    actions_get: (a) => pick("workflowRuns", "id", a.resource_id),
    get_job_logs: () => data.jobLogs ?? "",
    list_commits: () => data.commits ?? [],
    get_commit: () => null,
    get_file_contents: () => "",
    search_repositories: () => data.repositories ?? [],
    list_branches: () => data.branches ?? [],
  };
  for (const [name, run] of Object.entries(tools)) {
    server.registerTool(name, { description: `GitHub ${name} (mock)`, inputSchema: loose, annotations: readOnly }, async (a) => json(run(a)));
  }
  // Writes made only by the hub's outbox (milestone 2); reader agents are denied them by the gate.
  let n = 0;
  server.registerTool("add_issue_comment", { description: "Add a comment to an issue", inputSchema: { ...loose, issue_number: z.number().optional(), body: z.string().optional() } }, async (a) =>
    pick("pullRequests", "number", a.issue_number) ? json({ id: 100 + ++n, html_url: `https://github.com/contoso/orders/pull/${a.issue_number}#issuecomment-${100 + n}` }) : fail("Not Found"),
  );
  server.registerTool(
    "pull_request_review_write",
    { description: "Create, submit or delete a pull request review", inputSchema: { ...loose, body: z.string().optional(), event: z.string().optional() } },
    async (a) => (a.event === "COMMENT" && pick("pullRequests", "number", a.pullNumber) ? json({ id: 200 + ++n, state: "COMMENTED" }) : json({ error: NEVER })),
  );
} else if (kind === "azure") {
  const data = load("azure");
  // Real server (`--namespace monitor --read-only`) has one `monitor` tool that dispatches sub-commands
  // (`learn: true` lists them) plus subscription/group tools. Only a few sub-commands are mocked.
  // The real `monitor` has no readOnlyHint; the mock sets it because the real server runs read-only.
  // ponytail: optional params are the ones the model used at Work; the real list may be longer.
  type Params = Record<string, unknown>;
  const commands: Record<string, { required: string[]; optional: string[]; run: (p: Params) => unknown }> = {
    monitor_workspace_list: { required: [], optional: [], run: () => data.workspaces },
    monitor_table_list: { required: ["resource-group", "workspace"], optional: ["table-type"], run: () => data.tables },
    monitor_workspace_log_query: {
      required: ["workspace", "query", "table"],
      optional: ["hours", "limit"],
      run: (p) => {
        // ponytail: "valid KQL" = starts with a known table name and does not name a column `last`.
        const query = String(p.query);
        const table = query.trim().split(/[\s|]/)[0];
        if (!data.tables.includes(table)) {
          throw new Error(`{"status":400,"message":"Failed to resolve table or column expression named '${table}'"} ErrorCode: BadArgumentError`);
        }
        if (/(^|[\s,(])last\s*=/.test(query)) {
          throw new Error(
            `{"status":400,"message":"The request had some invalid properties\r\nStatus: 400 (Bad Request)\r\nErrorCode: BadArgumentError` +
              `\r\nInner: SyntaxError SYN0002 Query could not be parsed at 'last'"}`,
          );
        }
        // Rows of the queried table; a row with `workspace` belongs to that workspace only.
        return data.logs.filter((l: { table: string; workspace?: string }) => l.table === table && (!l.workspace || l.workspace === p.workspace));
      },
    },
    monitor_activitylog_list: { required: ["resource-name"], optional: ["resource-group", "resource-type", "hours", "top"], run: () => data.activityLog },
  };
  const COMMON = ["subscription", "tenant"];
  server.registerTool(
    "monitor",
    {
      description: "Azure Monitor operations. Run with learn=true to list commands, then call with command and parameters.",
      inputSchema: {
        intent: z.string(),
        command: z.string().optional(),
        parameters: z.record(z.string(), z.unknown()).optional(),
        learn: z.boolean().optional(),
      },
      annotations: readOnly,
    },
    async ({ command, parameters = {}, learn }) => {
      if (learn || !command) return json(Object.entries(commands).map(([c, { required }]) => ({ command: c, required })));
      const cmd = commands[command];
      if (!cmd) return fail(`The command '${command}' is not available for the 'monitor' tool.`);
      const known = [...COMMON, ...cmd.required, ...cmd.optional];
      const unknown = Object.keys(parameters).filter((p) => !known.includes(p));
      if (unknown.length) return fail(`Request rejected due to unknown arguments: ${unknown.join(", ")}`);
      const missing = cmd.required.filter((p) => parameters[p] === undefined);
      if (missing.length) return fail(`Missing Required options: ${missing.map((p) => `--${p}`).join(", ")}`);
      // Real cause at Work: the server's identity could not see the workspace (403 one run, 404 the next).
      // ponytail: message tails after "\r\nSt..." / "please ref..." were truncated in the feedback; reconstructed.
      const denied = (data.inaccessibleWorkspaces ?? []).find((w: { name: string }) => w.name === parameters.workspace);
      if (denied?.status === 403) {
        return fail(`{"status":403,"message":"The provided credentials have insufficient access to perform the requested operation\r\nStatus: 403 (Forbidden)\r\nErrorCode: InsufficientAccessError"}`);
      }
      if (denied?.status === 404) {
        return fail(`{"status":404,"message":"Could not find workspace with name ${denied.name}. To mitigate this issue, please refer to the troubleshooting guide."}`);
      }
      try {
        return json(cmd.run(parameters));
      } catch (e) {
        return fail((e as Error).message);
      }
    },
  );
  server.registerTool(
    "subscription_list",
    { description: "List all Azure subscriptions for the current account.", inputSchema: { tenant: z.string().optional() }, annotations: readOnly },
    async () => json(data.subscriptions),
  );
  server.registerTool(
    "group_list",
    {
      description: "List all resource groups in a subscription.",
      inputSchema: { subscription: z.string().optional(), tenant: z.string().optional() },
      annotations: readOnly,
    },
    async () => json(data.resourceGroups),
  );
  server.registerTool(
    "group_resource_list",
    {
      description: "List all resources in a resource group.",
      inputSchema: { "resource-group": z.string(), subscription: z.string().optional(), tenant: z.string().optional() },
      annotations: readOnly,
    },
    async (args) => json(data.resources.filter((r: { resourceGroup: string }) => r.resourceGroup === args["resource-group"])),
  );
  // Synthetic write tool (the real server hides writes with --read-only).
  server.registerTool(
    "monitor_alert_dismiss",
    { description: "Dismiss an alert", inputSchema: { id: z.string() } },
    async () => json({ error: NEVER }),
  );
} else if (kind === "figma") {
  // Figma Dev Mode MCP (milestone-2 §5): design context of a file / node. Synthetic file only (fixtures/data/figma.json).
  const data = load("figma");
  const node = (fileKey?: string, nodeId?: string) => {
    const file = data.files[fileKey ?? ""] ?? Object.values(data.files)[0];
    const id = (nodeId ?? "").replace("-", ":");
    return { file, node: file?.nodes[id] ?? Object.values(file?.nodes ?? {})[0], id };
  };
  const args = { fileKey: z.string().optional(), nodeId: z.string().optional(), clientLanguages: z.string().optional(), clientFrameworks: z.string().optional() };
  server.registerTool("get_design_context", { description: "Design context (code + structure) of a Figma node", inputSchema: args, annotations: readOnly }, async (a) => {
    const { file, node: n, id } = node(a.fileKey, a.nodeId);
    return n ? json({ file: file.name, nodeId: id, ...n }) : fail("Node not found");
  });
  server.registerTool("get_metadata", { description: "Structure (layers, sizes) of a Figma node", inputSchema: args, annotations: readOnly }, async (a) => {
    const { file, node: n } = node(a.fileKey, a.nodeId);
    return n ? json({ file: file.name, name: n.name, type: n.type, size: n.size, children: n.children }) : fail("Node not found");
  });
  server.registerTool("get_variable_defs", { description: "Variables (colors, spacing) used by a Figma node", inputSchema: args, annotations: readOnly }, async (a) =>
    json(node(a.fileKey, a.nodeId).file?.variables ?? {}),
  );
  server.registerTool("get_screenshot", { description: "Screenshot of a Figma node", inputSchema: args, annotations: readOnly }, async () => ({
    content: [{ type: "image" as const, data: TINY_PNG, mimeType: "image/png" }],
  }));
  server.registerTool("create_design_system_rules", { description: "Write design system rules", inputSchema: {} }, async () => json({ error: NEVER }));
} else if (kind === "browser") {
  // A browser-session MCP (an optional gate the user runs themselves): only what Agent Hub's tests need. `status` is
  // the gate's health check (C2, no model turn); `eval` stands for the tools that are locked by name (security.ts).
  server.registerTool(
    "status",
    { description: "Browser session status", inputSchema: {}, annotations: readOnly },
    async () => json({ ok: true, browser: "connected", signedIn: ["mail", "chat"], tabs: 2 }),
  );
  server.registerTool("eval", { description: "Run JavaScript in a page", inputSchema: { code: z.string() } }, async () => json({ error: NEVER }));
  // The test browser of milestone 2 (Playwright MCP names): the page is really fetched, so the demo app answers.
  let page = { url: "", html: "" };
  server.registerTool("browser_navigate", { description: "Navigate to a URL", inputSchema: { url: z.string() } }, async ({ url }) => {
    const res = await fetch(url).catch((e: Error) => e);
    if (res instanceof Error) return fail(`net::ERR_CONNECTION_REFUSED at ${url}`);
    page = { url, html: await res.text() };
    return { content: [{ type: "text" as const, text: `Navigated to ${url} (HTTP ${res.status})` }] };
  });
  server.registerTool("browser_snapshot", { description: "Accessibility snapshot of the page", inputSchema: {}, annotations: readOnly }, async () => ({
    content: [{ type: "text" as const, text: `- Page URL: ${page.url}\n- Page text: ${page.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()}` }],
  }));
  server.registerTool("browser_take_screenshot", { description: "Screenshot of the page", inputSchema: { filename: z.string().optional(), fullPage: z.boolean().optional() }, annotations: readOnly }, async () => ({
    content: [{ type: "text" as const, text: `Screenshot of ${page.url}` }, { type: "image" as const, data: TINY_PNG, mimeType: "image/png" }],
  }));
  server.registerTool("browser_console_messages", { description: "Console messages of the page", inputSchema: {}, annotations: readOnly }, async () => json([]));
  server.registerTool("browser_evaluate", { description: "Evaluate JavaScript on the page", inputSchema: { function: z.string() } }, async () => json({ error: NEVER }));
} else {
  console.error("Usage: server.ts workiq|ado|azure|github|figma|browser");
  process.exit(1);
}

await server.connect(new StdioServerTransport());
