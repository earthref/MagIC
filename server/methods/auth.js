// Server-side sessions and method authorization.
//
// The apps have no Meteor accounts: logging in sets cookies that the browser reads back and
// passes to methods as arguments, so by themselves the methods cannot tell who is calling.
// This module closes that gap in one place:
//
//  - Logging in (password or ORCID) returns a signed session token. The browser keeps it in
//    the `er_session` cookie and presents it with `erAuthenticate` whenever it (re)connects,
//    which binds the user to the DDP connection (`this.userId`).
//  - `secureMethods(guards)` wraps every registered method with the guard its app declares in
//    guards.js. A method named es* or s3* without a guard is refused to clients.
//  - Server code calls a guarded method through `callInternal`, which runs the unwrapped
//    handler.
//
// The file is identical in the MagIC, CDR, KArAr and KdD repositories.

import crypto from "crypto";
import { Meteor } from "meteor/meteor";
import opensearch from "@opensearch-project/opensearch";

const settings = Meteor.settings || {};
const sessionSettings = settings.session || {};

const esClient = new opensearch.Client({
  node: (settings.opensearch && settings.opensearch.node) || "",
  keepAlive: false,
  requestTimeout: 60 * 1000,
});
const erUsersIndex = "er_users";

const SESSION_DAYS = 30;

// Development servers are the administrators' own machines (the admin buttons only render
// there), so the guards are off unless settings.session.enforce turns them on for testing.
const enforce = !Meteor.isDevelopment || !!sessionSettings.enforce;

// All four apps share the users and the `.earthref.org` cookies, so they must share the
// signing secret. Without an explicit settings.session.secret it is derived from the ORCID
// client secret, which every deployment already has in common.
const secret = (() => {
  if (sessionSettings.secret) return String(sessionSettings.secret);
  const base =
    settings.orcid &&
    (settings.orcid.client_secret || settings.orcid.sandbox_client_secret);
  if (base)
    return crypto
      .createHash("sha256")
      .update(`earthref-session-v1:${base}`)
      .digest("hex");
  console.warn(
    "auth: no settings.session.secret or settings.orcid.client_secret, sessions will not survive a restart."
  );
  return crypto.randomBytes(32).toString("hex");
})();

function sign(payload) {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

export function issueToken(id) {
  const expires = Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
  const payload = `v1.${parseInt(id)}.${expires}`;
  return `${payload}.${sign(payload)}`;
}

// Returns the user ID the token was issued for, or undefined.
export function verifyToken(token) {
  if (typeof token !== "string" || token.length > 200) return undefined;
  const parts = token.split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return undefined;
  const [version, id, expires, signature] = parts;
  if (!/^\d+$/.test(id) || !/^\d+$/.test(expires)) return undefined;
  const expected = Buffer.from(sign(`${version}.${id}.${expires}`));
  const given = Buffer.from(signature);
  if (
    expected.length !== given.length ||
    !crypto.timingSafeEqual(expected, given)
  )
    return undefined;
  if (parseInt(expires) < Date.now()) return undefined;
  return parseInt(id);
}

function denied(reason) {
  return new Meteor.Error("not-authorized", reason || "Not authorized.");
}

function notLoggedIn() {
  return new Meteor.Error("not-logged-in", "Please log in again.");
}

function isAdmin(handle) {
  if (!enforce) return true;
  const admins = (settings.admins || []).map((x) =>
    String(x).replace(/^@/, "").toLowerCase()
  );
  return admins.includes(handle);
}

// The logged in user of this connection: { id, handle, contributor, isAdmin }.
export async function requireUser(invocation) {
  const id = invocation && invocation.userId;
  if (!id || !/^\d+$/.test(String(id))) throw notLoggedIn();
  let user;
  try {
    const resp = await esClient.search({
      index: erUsersIndex,
      size: 1,
      body: {
        _source: ["id", "handle"],
        query: { term: { id: parseInt(id) } },
      },
    });
    user = resp.body.hits.hits.length && resp.body.hits.hits[0]._source;
  } catch (error) {
    console.error("auth requireUser", id, error.message);
    throw new Meteor.Error("auth", "Failed to check your account.");
  }
  if (!user) throw notLoggedIn();
  const handle = String(user.handle || `user${parseInt(id)}`).toLowerCase();
  return {
    id: parseInt(id),
    handle,
    contributor: `@${handle}`,
    isAdmin: isAdmin(handle),
  };
}

// The ID of the user with this handle, or undefined. `user<ID>` is the handle of an account
// that has not chosen one.
export async function getUserIDByHandle(handle) {
  handle = String(handle).toLowerCase();
  const resp = await esClient.search({
    index: erUsersIndex,
    size: 1,
    body: {
      _source: ["id"],
      query: { term: { "handle.raw": handle } },
      sort: { id: "desc" },
    },
  });
  if (resp.body.hits.hits.length) return resp.body.hits.hits[0]._source.id;
  const fallback = handle.match(/^user(\d+)$/);
  return fallback ? parseInt(fallback[1]) : undefined;
}

// Every app's contributions index: they share one cluster, and one EarthRef account.
const contributionIndices = ["magic", "cdr", "karar", "kdd"];

// Whether contributions are attributed to this handle in any app. Contributions name their
// contributor by handle, so a handle with contributions belongs to whoever made them, even
// when no account has it any more.
export async function handleHasContributions(handle) {
  handle = `@${String(handle).toLowerCase()}`;
  const resp = await esClient.search({
    index: contributionIndices.join(","),
    ignore_unavailable: true,
    size: 0,
    body: {
      terminate_after: 1,
      query: {
        term: {
          "summary.contribution.contributor.raw": {
            value: handle,
            case_insensitive: true,
          },
        },
      },
    },
  });
  const total = resp.body.hits.total;
  return (typeof total === "object" ? total.value : total) > 0;
}

// The logged in user, or undefined.
export async function optionalUser(invocation) {
  try {
    return await requireUser(invocation);
  } catch (error) {
    return undefined;
  }
}

// The caller must be logged in as user `id`, or be an administrator.
export async function requireSelf(invocation, id) {
  const user = await requireUser(invocation);
  if (String(user.id) !== String(id) && !user.isAdmin) throw denied();
  return user;
}

function checkIndex(index) {
  if (
    typeof index !== "string" ||
    !/^[a-z0-9][a-z0-9_.-]*$/.test(index) ||
    /^er_/.test(index)
  )
    throw denied("Unrecognized index.");
}

function checkID(id) {
  if (!/^\d+$/.test(String(id))) throw denied("Unrecognized contribution ID.");
  return parseInt(id);
}

// Who contributed contribution `id`, and whether it is activated.
async function getContribution(index, id) {
  checkIndex(index);
  id = checkID(id);
  let hits;
  try {
    const resp = await esClient.search({
      index,
      size: 10,
      body: {
        _source: [
          "summary.contribution.contributor",
          "summary.contribution._is_activated",
          "summary.contribution._private_key",
        ],
        query: {
          bool: {
            filter: [
              { term: { type: "contribution" } },
              { term: { "summary.contribution.id": id } },
            ],
          },
        },
      },
    });
    hits = resp.body.hits.hits;
  } catch (error) {
    console.error("auth getContribution", index, id, error.message);
    throw new Meteor.Error("auth", "Failed to check the contribution.");
  }
  if (!hits.length) return undefined;
  const summaries = hits.map(
    (hit) => (hit._source.summary && hit._source.summary.contribution) || {}
  );
  const contributors = [
    ...new Set(summaries.map((x) => String(x.contributor || "").toLowerCase())),
  ];
  return {
    id,
    // Ambiguous ownership is nobody's.
    contributor: contributors.length === 1 ? contributors[0] : "",
    // As stored, for writing back.
    contributorOnRecord:
      contributors.length === 1 ? summaries[0].contributor : undefined,
    isActivated: summaries.some((x) => String(x._is_activated) === "true"),
    privateKeys: summaries.map((x) => x._private_key).filter((x) => x),
  };
}

// The caller must be the contributor of contribution `id`, or an administrator.
export async function requireContributor(
  invocation,
  index,
  id,
  { allowActivated = true } = {}
) {
  const user = await requireUser(invocation);
  const contribution = await getContribution(index, id);
  if (!contribution) throw denied("Unrecognized contribution.");
  if (!user.isAdmin) {
    if (!contribution.contributor || contribution.contributor !== user.contributor)
      throw denied();
    if (contribution.isActivated && !allowActivated)
      throw denied("An activated contribution cannot be changed this way.");
  }
  return { user, contribution };
}

// An activated contribution is public. A private one is for its contributor, an
// administrator, or whoever holds its private key.
export async function requireReader(invocation, index, id, privateKey) {
  const contribution = await getContribution(index, id);
  if (!contribution || contribution.isActivated) return contribution;
  if (
    typeof privateKey === "string" &&
    privateKey &&
    contribution.privateKeys.includes(privateKey)
  )
    return contribution;
  const user = await requireUser(invocation);
  if (
    !user.isAdmin &&
    (!contribution.contributor || contribution.contributor !== user.contributor)
  )
    throw denied();
  return contribution;
}

// A user returned to a browser: no ORCID access token, and a fresh session token when it is
// the caller's own record. `logIn` binds the connection to the user first.
export function userForClient(invocation, user, { logIn = false } = {}) {
  if (!user || !user.id) return user;
  user = { ...user };
  if (user.orcid) {
    user.orcid = { ...user.orcid };
    delete user.orcid.token;
  }
  if (logIn && invocation.setUserId) invocation.setUserId(String(user.id));
  if (logIn || String(invocation.userId) === String(user.id))
    user.token = issueToken(user.id);
  return user;
}

// Guards for guards.js. A guard is { before, after, logsIn }:
//   before(invocation, args) throws to refuse the call, and may return replacement args
//     (skipped on a development server);
//   after(invocation, result, args) may replace the result (always runs);
//   logsIn marks a method whose `after` binds the connection to a user.
export const PUBLIC = {};

// Searching is public, and the caller writes the query. The search methods add their own
// filters (latest version, activated, type) beside it, so a query can only narrow what they
// allow, as long as:
//  - the index is the app's own, whatever the caller names;
//  - queries and filters are lists of query objects (the methods skip anything else, and
//    with it their own activated filter);
//  - a private key opens private contributions only as a plain list of keys to match;
//  - counting contributions that are not activated is for their contributor;
//  - nothing runs a script or reads another index.
const privateKeyField = "summary.contribution._private_key";
const activatedField = "summary.contribution._is_activated";
const contributorField = "summary.contribution.contributor.raw";
const forbiddenSearchKeys = [
  "index",
  "script",
  "_script",
  "scripted_metric",
  "script_score",
  "script_fields",
  "runtime_mappings",
  "wrapper",
  "percolate",
];

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function checkSearchClause(value, depth = 0) {
  if (depth > 32) throw denied("Unrecognized search.");
  if (Array.isArray(value))
    value.forEach((item) => checkSearchClause(item, depth + 1));
  else if (value !== null && typeof value === "object") {
    if (!isPlainObject(value)) throw denied("Unrecognized search.");
    Object.keys(value).forEach((key) => {
      if (forbiddenSearchKeys.includes(key)) throw denied("Unrecognized search.");
      checkSearchClause(value[key], depth + 1);
    });
  }
}

function searchClauses(clauses) {
  if (clauses === undefined || clauses === null) return [];
  if (!Array.isArray(clauses) || !clauses.every(isPlainObject))
    throw denied("Unrecognized search.");
  return clauses;
}

export function searchGuard(appIndex) {
  return {
    async before(invocation, [params, ...rest]) {
      if (!isPlainObject(params)) throw denied("Unrecognized search.");
      const queries = searchClauses(params.queries);
      const filters = searchClauses(params.filters);
      ["type", "countField"].forEach((name) => {
        if (params[name] !== undefined && typeof params[name] !== "string")
          throw denied("Unrecognized search.");
      });
      [queries, filters, params.aggs, params.sort, params.source].forEach(
        (value) => checkSearchClause(value)
      );

      // A private key: { terms: { [privateKeyField]: [key, ...] } } and nothing else.
      queries.forEach((query) => {
        if (!isPlainObject(query.terms) || !(privateKeyField in query.terms)) return;
        const keys = query.terms[privateKeyField];
        if (
          Object.keys(query).length !== 1 ||
          Object.keys(query.terms).length !== 1 ||
          !Array.isArray(keys) ||
          !keys.every((key) => typeof key === "string")
        )
          throw denied("Unrecognized search.");
      });

      const next = { ...params, index: appIndex, queries, filters };

      // esCount leaves out its activated filter when the caller names that field, for the
      // contributor's own counts of private contributions.
      const countsPrivate = [...queries, ...filters].some(
        (clause) =>
          isPlainObject(clause.term) &&
          activatedField in clause.term &&
          clause.term[activatedField] !== "true"
      );
      if (countsPrivate) {
        const user = await requireUser(invocation);
        if (!user.isAdmin) {
          const own = [user.contributor];
          filters.forEach((clause) => {
            const named = isPlainObject(clause.term) && clause.term[contributorField];
            if (
              typeof named === "string" &&
              named.toLowerCase() === user.contributor &&
              !own.includes(named)
            )
              own.push(named);
          });
          next.filters = [...filters, { terms: { [contributorField]: own } }];
        }
      }
      return [next, ...rest];
    },
  };
}
export const INTERNAL = {
  before() {
    throw denied();
  },
};

const originals = {};

function handlerFor(name) {
  const handler = originals[name] || Meteor.server.method_handlers[name];
  if (!handler) throw new Meteor.Error(404, `Method '${name}' not found`);
  return handler;
}

// Run a method from server code without its guard. Returns a promise, or takes a trailing
// callback like Meteor.call.
export function callInternal(name, ...args) {
  const callback =
    args.length && typeof args[args.length - 1] === "function"
      ? args.pop()
      : undefined;
  const invocation = {
    userId: null,
    connection: null,
    isSimulation: false,
    unblock() {},
    setUserId() {},
  };
  const promise = new Promise((resolve) =>
    resolve(handlerFor(name).apply(invocation, args))
  );
  if (!callback) return promise;
  promise.then(
    (result) => callback(undefined, result),
    (error) => callback(error)
  );
  return undefined;
}

// Wrap every method registered so far. Call once, after all Meteor.methods() calls.
export function secureMethods(guards) {
  const handlers = Meteor.server.method_handlers;
  Object.keys(handlers).forEach((name) => {
    if (originals[name]) return;
    const original = handlers[name];
    originals[name] = original;
    let guard = guards[name];
    if (!guard && /^(es|s3)[A-Z]/.test(name)) {
      console.warn(`auth: method ${name} has no guard, refusing it to clients.`);
      guard = INTERNAL;
    }
    if (!guard || guard === PUBLIC) return;
    handlers[name] = async function (...args) {
      // setUserId is refused once a method has unblocked.
      if (guard.logsIn) this.unblock = () => {};
      if (enforce && guard.before) {
        const replaced = await guard.before(this, args);
        if (Array.isArray(replaced)) args = replaced;
      }
      const result = original.apply(this, args);
      return guard.after ? guard.after(this, await result, args) : result;
    };
  });
  Object.keys(guards).forEach((name) => {
    if (!originals[name]) console.warn(`auth: guard for unknown method ${name}.`);
  });
}

Meteor.methods({
  // Bind this connection to the user of a session token. Not unblocked on purpose: the
  // methods the browser sends after it wait for the answer.
  erAuthenticate(token) {
    const id = verifyToken(token);
    this.setUserId(id ? String(id) : null);
    return id ? { id, token: issueToken(id) } : false;
  },

  erLogOut() {
    this.setUserId(null);
    return true;
  },
});
