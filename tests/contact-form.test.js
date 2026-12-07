const test = require("node:test");
const assert = require("node:assert/strict");
const form = require("../assets/js/contact-form.js");

const submission = {
  name: "Ada Notary",
  email: "ada@example.com",
  phone: "208-555-0100",
  service: "In-Office (Eagle)",
  message: "Need a signing Thursday",
  consent: "Yes",
  honey: "",
  page: "https://idaho-notary.com/contact",
  submitted: "Mon, Dec 7, 2026, 9:00 AM MST / 2026-12-07T16:00:00.000Z"
};

function mockFetch(routes) {
  const calls = [];
  async function fn(url, opts) {
    const body = JSON.parse(opts.body);
    calls.push({ url, body });
    const route = routes.find((item) => url.includes(item.match));
    if (!route) return { status: 500, async text() { return "no route"; } };
    if (route.throw) throw new Error(route.throw);
    const payload = typeof route.body === "string" ? route.body : JSON.stringify(route.body);
    return { status: route.status, async text() { return payload; } };
  }
  fn.calls = calls;
  return fn;
}

test("subject is filterable and reply-to is the customer", () => {
  const endpoints = form.buildEndpoints({
    web3formsKey: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    formspreeId: "https://formspree.io/f/abc123xyz"
  });
  assert.equal(endpoints.map((item) => item.id).join(","), "web3forms,formspree,formsubmit");
  assert.equal(endpoints[1].url, "https://formspree.io/f/abc123xyz");

  const web3 = form.payloadFor(endpoints[0], submission);
  const spree = form.payloadFor(endpoints[1], submission);
  const legacy = form.payloadFor(endpoints[2], submission);
  for (const body of [web3, spree, legacy]) {
    const subject = body.subject || body._subject;
    assert.match(subject, /^\[idaho-notary\.com form\] Ada Notary$/);
    assert.equal(body.replyto || body._replyto, "ada@example.com");
    assert.equal(body.email, "ada@example.com");
    assert.equal(body.Page, submission.page);
    assert.equal(body.Submitted, submission.submitted);
    assert.equal(body.Phone, "208-555-0100");
    assert.equal(body.Message, "Need a signing Thursday");
  }
});

test("blank and placeholder keys are skipped", () => {
  const endpoints = form.buildEndpoints({ web3formsKey: "", formspreeId: "YOUR_FORM_ID" });
  assert.deepEqual(endpoints.map((item) => item.id), ["formsubmit"]);
  assert.equal(form.usable("paste-key-here"), false);
  assert.equal(form.usable("short"), false);
});

test("an HTML 200 or a 521 is not success", () => {
  assert.equal(form.accepted("web3forms", 200, null), false);
  assert.equal(form.accepted("formsubmit", 521, { success: true }), false);
  assert.equal(form.accepted("formspree", 200, { ok: false, error: "nope" }), false);
  assert.equal(form.accepted("formspree", 200, { ok: true }), true);
  assert.equal(form.accepted("formsubmit", 200, { success: "true" }), true);
  assert.equal(form.accepted("web3forms", 200, { success: true }), true);
});

test("total failure resolves not-ok and does not claim success", async () => {
  const fetchImpl = mockFetch([
    { match: "formsubmit.co", status: 521, body: "<html>Error 521</html>" }
  ]);
  const result = await form.deliver(submission, form.buildEndpoints({}), fetchImpl);
  assert.equal(result.ok, false);
  assert.deepEqual(result.via, []);
  assert.equal(fetchImpl.calls.length, 1);
});

test("primary failure falls through to the next provider", async () => {
  const fetchImpl = mockFetch([
    { match: "web3forms.com", status: 500, body: { success: false } },
    { match: "formspree.io", status: 200, body: { ok: true } }
  ]);
  const endpoints = form.buildEndpoints({
    web3formsKey: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    formspreeId: "abc123xyz"
  });
  const result = await form.deliver(submission, endpoints, fetchImpl);
  assert.equal(result.ok, true);
  assert.deepEqual(result.via, ["formspree"]);
  assert.equal(fetchImpl.calls.some((call) => call.url.includes("formsubmit.co")), false);
});

test("both new providers failing tries FormSubmit once", async () => {
  const fetchImpl = mockFetch([
    { match: "web3forms.com", status: 0, throw: "down" },
    { match: "formspree.io", status: 503, body: "down" },
    { match: "formsubmit.co", status: 200, body: { success: "true" } }
  ]);
  const endpoints = form.buildEndpoints({
    web3formsKey: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    formspreeId: "abc123xyz"
  });
  const result = await form.deliver(submission, endpoints, fetchImpl);
  assert.equal(result.ok, true);
  assert.deepEqual(result.via, ["formsubmit"]);
  assert.equal(fetchImpl.calls.filter((call) => call.url.includes("formsubmit.co")).length, 1);
});

test("a stored primary still tries FormSubmit when the copy provider failed", async () => {
  const fetchImpl = mockFetch([
    { match: "web3forms.com", status: 200, body: { success: true } },
    { match: "formspree.io", status: 502, body: "bad gateway" },
    { match: "formsubmit.co", status: 200, body: { success: true } }
  ]);
  const endpoints = form.buildEndpoints({
    web3formsKey: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    formspreeId: "abc123xyz"
  });
  const result = await form.deliver(submission, endpoints, fetchImpl);
  assert.equal(result.ok, true);
  assert.deepEqual(result.via, ["web3forms", "formsubmit"]);
});

test("both providers accepting does not also post to FormSubmit", async () => {
  const fetchImpl = mockFetch([
    { match: "web3forms.com", status: 200, body: { success: true } },
    { match: "formspree.io", status: 200, body: { ok: true } }
  ]);
  const endpoints = form.buildEndpoints({
    web3formsKey: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    formspreeId: "abc123xyz"
  });
  const result = await form.deliver(submission, endpoints, fetchImpl);
  assert.equal(result.ok, true);
  assert.deepEqual(result.via.sort(), ["formspree", "web3forms"]);
  assert.equal(fetchImpl.calls.some((call) => call.url.includes("formsubmit.co")), false);
});

test("without new keys, Web3Forms is not called and FormSubmit runs in parallel with nothing else", async () => {
  const fetchImpl = mockFetch([
    { match: "formsubmit.co", status: 200, body: { success: true } }
  ]);
  const result = await form.deliver(submission, form.buildEndpoints({}), fetchImpl);
  assert.equal(result.ok, true);
  assert.deepEqual(result.via, ["formsubmit"]);
  assert.equal(fetchImpl.calls.length, 1);
  assert.match(fetchImpl.calls[0].body._subject, /^\[idaho-notary\.com form\]/);
});

test("a filled honeypot does not call any endpoint", async () => {
  const fetchImpl = mockFetch([]);
  const result = await form.deliver(
    Object.assign({}, submission, { honey: "spam-bot" }),
    form.buildEndpoints({ web3formsKey: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }),
    fetchImpl
  );
  assert.equal(result.ok, true);
  assert.equal(result.bot, true);
  assert.equal(fetchImpl.calls.length, 0);
});

test("a network error is a failed attempt, not a thrown error", async () => {
  const fetchImpl = mockFetch([{ match: "formsubmit.co", throw: "timeout" }]);
  const result = await form.deliver(submission, form.buildEndpoints({}), fetchImpl);
  assert.equal(result.ok, false);
});
