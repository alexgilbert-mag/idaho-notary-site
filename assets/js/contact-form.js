/* Contact form delivery.
   Tries Web3Forms and Formspree together (separate companies, separate inboxes),
   then the existing FormSubmit endpoint if those do not accept the submission.
   Success is shown only after a provider accepts. A total failure stays on this
   page, keeps what was typed, and points to the phone number. */
(function (root, factory) {
  var api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MagContactForm = api;
  if (root && root.document) api.attach(root.document);
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  var WEB3FORMS_URL = "https://api.web3forms.com/submit";
  var FORMSUBMIT_URL = "https://formsubmit.co/ajax/11abbf3c0c0bb9e3ea5676d616ab985a";
  var SUCCESS_TEXT = "Thanks! Your message was sent. We'll get back to you as soon as possible.";
  var TIMEOUT_MS = 10000;

  function usable(value) {
    var v = String(value == null ? "" : value).trim();
    if (!v || v.length < 6) return false;
    if (/\s/.test(v)) return false;
    if (/^(your[_-]|paste|replace|changeme|todo\b|xxx)/i.test(v)) return false;
    return true;
  }

  function subjectFor(submission) {
    var who = String(submission.name || "").trim() || "New message";
    return "[idaho-notary.com form] " + who;
  }

  function formatStamp(date) {
    var pretty;
    try {
      pretty = new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Boise",
        weekday: "short",
        year: "numeric",
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        timeZoneName: "short"
      }).format(date);
    } catch (e) {
      pretty = date.toUTCString();
    }
    return pretty + " / " + date.toISOString();
  }

  function buildEndpoints(opts) {
    var list = [];
    var web3 = String((opts && opts.web3formsKey) || "").trim();
    var formspreeRaw = String((opts && opts.formspreeId) || "").trim();
    var formspreeMatch = formspreeRaw.match(/\/f\/([A-Za-z0-9]+)/);
    var formspree = formspreeMatch ? formspreeMatch[1] : formspreeRaw;
    if (usable(web3)) {
      list.push({ id: "web3forms", url: WEB3FORMS_URL, key: web3 });
    }
    if (usable(formspree) && /^[A-Za-z0-9]+$/.test(formspree)) {
      list.push({ id: "formspree", url: "https://formspree.io/f/" + formspree, key: formspree });
    }
    list.push({ id: "formsubmit", url: FORMSUBMIT_URL, key: "" });
    return list;
  }

  function payloadFor(endpoint, submission) {
    var subject = subjectFor(submission);
    var body = {
      Name: submission.name,
      email: submission.email,
      Phone: submission.phone || "(not provided)",
      Service: submission.service || "",
      Message: submission.message || "(no message)",
      "Text consent": submission.consent || "No",
      Page: submission.page || "",
      Submitted: submission.submitted || ""
    };
    if (endpoint.id === "web3forms") {
      body.access_key = endpoint.key;
      body.subject = subject;
      body.from_name = submission.name || "idaho-notary.com visitor";
      body.replyto = submission.email;
    } else if (endpoint.id === "formspree") {
      body._subject = subject;
      body._replyto = submission.email;
    } else if (endpoint.id === "formsubmit") {
      body._subject = subject;
      body._replyto = submission.email;
      body._template = "table";
    }
    return body;
  }

  function accepted(id, status, data) {
    if (!status || status < 200 || status >= 300) return false;
    if (!data || typeof data !== "object") return false;
    if (id === "web3forms") return data.success === true;
    if (id === "formspree") return data.ok === true;
    if (id === "formsubmit") return data.success === true || data.success === "true";
    return false;
  }

  function sendOne(endpoint, submission, fetchImpl) {
    var fetchFn = fetchImpl || (typeof fetch === "function" ? fetch : null);
    var body = payloadFor(endpoint, submission);
    if (!fetchFn) return Promise.resolve({ id: endpoint.id, ok: false, status: 0 });

    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = null;
    if (ctrl) {
      timer = setTimeout(function () { ctrl.abort(); }, TIMEOUT_MS);
    }

    return fetchFn(endpoint.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { data = null; }
        return {
          id: endpoint.id,
          ok: accepted(endpoint.id, res.status, data),
          status: res.status
        };
      });
    }).catch(function () {
      return { id: endpoint.id, ok: false, status: 0 };
    }).then(function (result) {
      if (timer) clearTimeout(timer);
      return result;
    });
  }

  function findEndpoint(endpoints, id) {
    for (var i = 0; i < endpoints.length; i++) {
      if (endpoints[i].id === id) return endpoints[i];
    }
    return null;
  }

  function deliver(submission, endpoints, fetchImpl) {
    if (String(submission.honey || "").trim()) {
      return Promise.resolve({ ok: true, via: [], bot: true });
    }

    var web3 = findEndpoint(endpoints, "web3forms");
    var formspree = findEndpoint(endpoints, "formspree");
    var legacy = findEndpoint(endpoints, "formsubmit");
    var jobs = [];
    if (web3) jobs.push(sendOne(web3, submission, fetchImpl));
    if (formspree) jobs.push(sendOne(formspree, submission, fetchImpl));
    var legacyInParallel = !!(legacy && !formspree);
    if (legacyInParallel) jobs.push(sendOne(legacy, submission, fetchImpl));

    return Promise.all(jobs).then(function (results) {
      var via = [];
      for (var i = 0; i < results.length; i++) {
        if (results[i].ok) via.push(results[i].id);
      }
      if (via.length) {
        var formspreeOk = via.indexOf("formspree") !== -1;
        var primaryOk = via.indexOf("web3forms") !== -1;
        if (formspree && !formspreeOk && primaryOk && legacy) {
          return sendOne(legacy, submission, fetchImpl).then(function (copy) {
            if (copy.ok) via.push("formsubmit");
            return { ok: true, via: via };
          });
        }
        return { ok: true, via: via };
      }
      if (legacy && !legacyInParallel) {
        return sendOne(legacy, submission, fetchImpl).then(function (last) {
          return last.ok ? { ok: true, via: ["formsubmit"] } : { ok: false, via: [] };
        });
      }
      return { ok: false, via: [] };
    });
  }

  function readSubmission(form) {
    function val(id) {
      var el = form.querySelector("#" + id);
      return el ? String(el.value || "").trim() : "";
    }
    var consent = form.querySelector('input[name="Text consent"]');
    var honey = form.querySelector('input[name="_honey"]');
    var page = "";
    try { page = root && root.location ? root.location.href : ""; } catch (e) { page = ""; }
    return {
      name: val("full_name"),
      email: val("email"),
      phone: val("phone_number"),
      service: val("service"),
      message: val("comment"),
      consent: consent && consent.checked ? "Yes" : "No",
      honey: honey ? String(honey.value || "") : "",
      page: page,
      submitted: formatStamp(new Date())
    };
  }

  function endpointsFromForm(form) {
    return buildEndpoints({
      web3formsKey: form.getAttribute("data-web3forms-key") || "",
      formspreeId: form.getAttribute("data-formspree-id") || ""
    });
  }

  function fillError(el, doc) {
    while (el.firstChild) el.removeChild(el.firstChild);
    el.appendChild(doc.createTextNode("We couldn't send your message just now. What you typed is still in the form. Please "));
    var call = doc.createElement("a");
    call.href = "tel:+12089018995";
    call.textContent = "call";
    el.appendChild(call);
    el.appendChild(doc.createTextNode(" or "));
    var sms = doc.createElement("a");
    sms.href = "sms:+12089018995";
    sms.textContent = "text (208) 901-8995";
    el.appendChild(sms);
    el.appendChild(doc.createTextNode(" and we'll take it from here."));
  }

  function attach(doc) {
    var form = doc.getElementById("contact-form");
    if (!form || form.getAttribute("data-contact-bound") === "1") return;
    form.setAttribute("data-contact-bound", "1");

    var successEl = form.querySelector(".form-success");
    var errorEl = form.querySelector(".form-error");
    var button = form.querySelector('button[type="submit"]');
    var buttonText = button ? button.textContent : "";

    function reveal(el) {
      if (!el) return;
      var scroll = function () {
        try { el.scrollIntoView({ block: "center", inline: "nearest" }); }
        catch (e) { try { el.scrollIntoView(true); } catch (e2) { /* ignore */ } }
      };
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) { /* ignore */ } }
      scroll();
      if (root && root.requestAnimationFrame) root.requestAnimationFrame(scroll);
    }

    function showSuccess() {
      if (errorEl) {
        errorEl.classList.remove("is-visible");
        errorEl.textContent = "";
      }
      if (successEl) {
        successEl.classList.add("is-visible");
        successEl.textContent = SUCCESS_TEXT;
        reveal(successEl);
      }
    }

    function showError() {
      if (successEl) {
        successEl.classList.remove("is-visible");
        successEl.textContent = "";
      }
      if (errorEl) {
        errorEl.classList.add("is-visible");
        fillError(errorEl, doc);
        reveal(errorEl);
      }
    }

    if (successEl && root && root.location && /[?&]sent=1\b/.test(root.location.search || "")) {
      showSuccess();
    }

    form.addEventListener("submit", function (ev) {
      if (typeof form.checkValidity === "function" && !form.checkValidity()) return;
      ev.preventDefault();
      if (form.getAttribute("data-submitting") === "1") return;

      var submission = readSubmission(form);
      if (String(submission.honey || "").trim()) {
        showSuccess();
        return;
      }

      form.setAttribute("data-submitting", "1");
      if (errorEl) {
        errorEl.classList.remove("is-visible");
        errorEl.textContent = "";
      }
      if (button) {
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
        button.textContent = "Sending…";
      }

      deliver(submission, endpointsFromForm(form)).then(function (result) {
        if (result && result.ok && !result.bot) {
          showSuccess();
          form.reset();
          try {
            var url = new URL(root.location.href);
            url.searchParams.set("sent", "1");
            url.hash = "contact-form";
            root.history.replaceState({}, "", url);
          } catch (e) { /* keep the inline success either way */ }
        } else if (result && result.ok && result.bot) {
          showSuccess();
        } else {
          showError();
        }
      }).catch(function () {
        showError();
      }).then(function () {
        form.removeAttribute("data-submitting");
        if (button) {
          button.disabled = false;
          button.removeAttribute("aria-busy");
          button.textContent = buttonText;
        }
      });
    });
  }

  return {
    usable: usable,
    subjectFor: subjectFor,
    formatStamp: formatStamp,
    buildEndpoints: buildEndpoints,
    payloadFor: payloadFor,
    accepted: accepted,
    deliver: deliver,
    readSubmission: readSubmission,
    attach: attach,
    SUCCESS_TEXT: SUCCESS_TEXT,
    FORMSUBMIT_URL: FORMSUBMIT_URL
  };
});
