"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, fetchJson } from "./api";
import { Alert } from "./components/Alert";
import { Language, LanguageToggle } from "./components/LanguageToggle";
import { dateLocale, format, messages, type MessageKey } from "./i18n";

type Endpoint = {
  endpointId: string;
  webhookUrl: string;
  viewerToken: string;
  createdAt: string;
  expiresAt: string;
};

type RequestSummary = {
  id: string;
  method: string;
  path: string;
  rawQuery: string | null;
  contentType: string | null;
  bodySize: number;
  createdAt: string;
};

type RequestDetail = RequestSummary & {
  headers: Record<string, string[]>;
  bodyBase64: string;
  bodyText: string | null;
  expiresAt: string;
};

// Access to the saved endpoint: "expired" and "unauthorized" replace the card with a message and a Create button.
type Access = "ok" | "expired" | "unauthorized";
type Notice = { key: MessageKey; seconds?: number };

// Keys are shared with earlier versions; saved endpoints and the language choice must keep loading.
const storageKey = "webhook-inspector.endpoint";
const languageKey = "webhook-inspector.language";
const maxTimerDelay = 2 ** 31 - 1;

function formatDate(value: string, language: Language) {
  return new Intl.DateTimeFormat(dateLocale(language), { dateStyle: "medium", timeStyle: "medium" }).format(new Date(value));
}

function displayPath(request: Pick<RequestSummary, "path" | "rawQuery">) {
  return request.rawQuery ? `${request.path}?${request.rawQuery}` : request.path;
}

function isEndpoint(value: unknown): value is Endpoint {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return ["endpointId", "webhookUrl", "viewerToken", "createdAt", "expiresAt"].every((field) => typeof candidate[field] === "string");
}

export default function Home() {
  const [endpoint, setEndpoint] = useState<Endpoint | null>(null);
  const [access, setAccess] = useState<Access>("ok");
  const [requests, setRequests] = useState<RequestSummary[]>([]);
  const [selectedRequest, setSelectedRequest] = useState<RequestDetail | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // Each message is shown next to the control that caused it, so there is one slot per place.
  const [listNotice, setListNotice] = useState<Notice | null>(null);
  const [createNotice, setCreateNotice] = useState<Notice | null>(null);
  const [urlNotice, setUrlNotice] = useState<Notice | null>(null);
  const [stacked, setStacked] = useState(false);
  const [copied, setCopied] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState(true);
  const [language, setLanguage] = useState<Language>("en");
  const [requestSearch, setRequestSearch] = useState("");
  const [confirmingForget, setConfirmingForget] = useState(false);

  const cardHeading = useRef<HTMLHeadingElement>(null);
  const expiredMessage = useRef<HTMLDivElement>(null);
  const forgetButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const createButton = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<"card" | "forget" | "create" | null>(null);
  const selection = useRef(0);
  const detailFocus = useRef<string | null>(null);

  const t = messages[language];

  useEffect(() => {
    void fetch("/api/backend/telemetry/page-view", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source: "landing" }),
      keepalive: true,
    }).catch(() => undefined);
  }, []);

  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = window.localStorage.getItem(storageKey);
    } catch {
      setStorageAvailable(false);
      return;
    }
    if (!saved) return;
    try {
      const parsed: unknown = JSON.parse(saved);
      if (isEndpoint(parsed)) setEndpoint(parsed);
    } catch {
      // A corrupted entry is ignored; it is left in place and replaced when a new endpoint is created.
    }
  }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(languageKey);
      if (saved === "en" || saved === "id") setLanguage(saved);
    } catch {
      // Storage may be blocked; the default language stays.
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  // Same breakpoint as the CSS (max-width: 700px): the detail is stacked below the list.
  useEffect(() => {
    const query = window.matchMedia("(max-width: 700px)");
    const update = () => setStacked(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  function changeLanguage(next: Language) {
    setLanguage(next);
    try {
      window.localStorage.setItem(languageKey, next);
    } catch {
      // The choice then lasts for this page view only.
    }
  }

  /** Maps a failed API call to an access change or a localized notice. Never shows server text. */
  const handleFailure = useCallback((cause: unknown, scope: "create" | "list" | "detail"): void => {
    const status = cause instanceof ApiError ? cause.status : 0;
    if (status === 401 && scope !== "create") {
      setAccess("unauthorized");
      return;
    }
    if (status === 404 && scope === "list") {
      setAccess("expired");
      return;
    }
    let next: Notice;
    if (status === 429) {
      const seconds = cause instanceof ApiError ? cause.retryAfter : null;
      next = seconds ? { key: "rateLimitedIn", seconds } : { key: "rateLimitedShortly" };
    } else {
      next = { key: scope === "create" ? "createFailed" : scope === "list" ? "listFailed" : "detailFailed" };
    }
    if (scope === "create") setCreateNotice(next);
    else setListNotice(next);
  }, []);

  const loadRequests = useCallback(async (current: Endpoint) => {
    setIsLoading(true);
    setListNotice(null);
    try {
      const list = await fetchJson<RequestSummary[]>(`/api/backend/endpoints/${current.endpointId}/requests`, {
        headers: { Authorization: `Bearer ${current.viewerToken}` },
      });
      setRequests(list);
      setAccess("ok");
    } catch (cause) {
      handleFailure(cause, "list");
    } finally {
      setIsLoading(false);
    }
  }, [handleFailure]);

  useEffect(() => {
    if (endpoint) void loadRequests(endpoint);
  }, [endpoint, loadRequests]);

  // Expiry while the page is open: ask the server when the stored expiry passes (the server decides, not the local clock).
  useEffect(() => {
    if (!endpoint || access !== "ok") return;
    const remaining = Date.parse(endpoint.expiresAt) - Date.now();
    const recheck = () => void loadRequests(endpoint);
    const timer = remaining > 0 && remaining < maxTimerDelay ? window.setTimeout(recheck, remaining + 500) : undefined;
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() >= Date.parse(endpoint.expiresAt)) recheck();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [endpoint, access, loadRequests]);

  // Focus management after the DOM for the new state exists.
  useEffect(() => {
    if (focusTarget.current === "card" && endpoint && access === "ok") {
      cardHeading.current?.focus();
      focusTarget.current = null;
    } else if (focusTarget.current === "forget" && !confirmingForget) {
      forgetButton.current?.focus();
      focusTarget.current = null;
    } else if (focusTarget.current === "create" && !endpoint) {
      createButton.current?.focus();
      focusTarget.current = null;
    }
  });

  useEffect(() => {
    if (confirmingForget) cancelButton.current?.focus();
  }, [confirmingForget]);

  useEffect(() => {
    if (access !== "ok") {
      setRequests([]);
      setSelectedRequest(null);
      setConfirmingForget(false);
      setListNotice(null);
      setUrlNotice(null);
      expiredMessage.current?.focus();
    }
  }, [access]);

  // After a detail has loaded: when stacked, bring it to the top of the screen and focus its heading.
  useEffect(() => {
    if (!selectedRequest || detailFocus.current !== selectedRequest.id) return;
    detailFocus.current = null;
    if (!stacked) return;
    document.getElementById("detail-panel")?.scrollIntoView({ block: "start" });
    document.getElementById("detail-heading")?.focus({ preventScroll: true });
  }, [selectedRequest, stacked]);

  function backToList() {
    const id = selectedRequest?.id;
    const target = Array.from(document.querySelectorAll<HTMLElement>("[data-request-id]")).find((element) => element.dataset.requestId === id);
    if (!target) {
      document.getElementById("request-search")?.focus();
      return;
    }
    target.scrollIntoView({ block: "center" });
    target.focus({ preventScroll: true });
  }

  async function createEndpoint() {
    setIsCreating(true);
    setCreateNotice(null);
    setSelectedRequest(null);
    try {
      const created = await fetchJson<Endpoint>("/api/backend/endpoints", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      try {
        window.localStorage.setItem(storageKey, JSON.stringify(created));
      } catch {
        setStorageAvailable(false);
      }
      setRequests([]);
      setAccess("ok");
      setConfirmingForget(false);
      focusTarget.current = "card";
      setEndpoint(created);
    } catch (cause) {
      handleFailure(cause, "create");
    } finally {
      setIsCreating(false);
    }
  }

  async function selectRequest(request: RequestSummary) {
    if (!endpoint) return;
    const current = ++selection.current;
    const stale = () => current !== selection.current;
    const headers = { Authorization: `Bearer ${endpoint.viewerToken}` };
    setListNotice(null);
    try {
      const detail = await fetchJson<RequestDetail>(`/api/backend/endpoints/${endpoint.endpointId}/requests/${request.id}`, { headers });
      if (stale()) return; // a newer selection owns the detail and the focus
      detailFocus.current = detail.id;
      setSelectedRequest(detail);
    } catch (cause) {
      if (stale()) return;
      if (cause instanceof ApiError && cause.status === 404) {
        // The API answers 404 both for a missing request and for an expired endpoint: the list tells them apart.
        setSelectedRequest(null);
        try {
          const list = await fetchJson<RequestSummary[]>(`/api/backend/endpoints/${endpoint.endpointId}/requests`, { headers });
          if (stale()) return;
          setRequests(list);
          setListNotice({ key: "requestGone" });
        } catch (listCause) {
          if (!stale()) handleFailure(listCause, "list");
        }
        return;
      }
      handleFailure(cause, "detail");
    }
  }

  async function copyWebhookUrl() {
    if (!endpoint) return;
    setUrlNotice(null);
    try {
      await navigator.clipboard.writeText(endpoint.webhookUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setUrlNotice({ key: "copyFailed" });
    }
  }

  function forgetEndpoint() {
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      setStorageAvailable(false);
    }
    focusTarget.current = "create";
    setConfirmingForget(false);
    setEndpoint(null);
    setAccess("ok");
    setRequests([]);
    setSelectedRequest(null);
    setListNotice(null);
    setCreateNotice(null);
    setUrlNotice(null);
    setRequestSearch("");
  }

  function cancelForget() {
    focusTarget.current = "forget";
    setConfirmingForget(false);
  }

  const filteredRequests = requests.filter((request) =>
    `${request.method} ${displayPath(request)} ${request.contentType ?? ""}`.toLowerCase().includes(requestSearch.toLowerCase()),
  );

  const noticeText = (notice: Notice | null) => (notice ? (notice.seconds ? format(t[notice.key], { n: notice.seconds }) : t[notice.key]) : null);
  const createError = createNotice && <Alert stamp={createNotice}>{noticeText(createNotice)}</Alert>;
  const hasEndpoint = endpoint !== null;

  const intro = <p className="intro">{t.intro}</p>;
  const howItWorks = (
    <div className="how-it-works">
      <p className="eyebrow">{t.howTitle}</p>
      <ol>
        <li>{t.step1}</li>
        <li>{t.step2}</li>
        <li>{t.step3}</li>
      </ol>
      {/* A plain link: /docs redirects to another origin, which a prefetched Next.js link cannot follow. */}
      <a className="guide-link" href="/docs">{t.guideLink}</a>
    </div>
  );
  const benefits = (
    <section className="benefits" aria-labelledby="benefits-heading">
      <p className="eyebrow">{t.benefitsEyebrow}</p>
      <h2 id="benefits-heading">{t.benefitsHeading}</h2>
      <p className="muted">{t.benefitsText}</p>
    </section>
  );

  return (
    <>
      <header className="site-header">
        <div className="site-header-inner">
          <a className="brand" href="https://mikrolyt.com"><Image className="brand-mark" src="/icon.svg" alt="" width={34} height={34} unoptimized /><span className="wordmark">Hookbin <small>by Mikrolyt</small><span className="dot">.</span></span></a>
          <LanguageToggle language={language} onChange={changeLanguage} label={t.htmlLanguageLabel} />
        </div>
      </header>
      <div className="route-stripe" />
      <main>
      <section className="hero">
        <p className="eyebrow">{t.eyebrow}</p>
        <h1>Hookbin</h1>
        {!hasEndpoint && (
          <>
            {intro}
            {howItWorks}
            <button type="button" ref={createButton} onClick={() => void createEndpoint()} disabled={isCreating}>
              {isCreating ? t.creating : t.create}
            </button>
            {createError}
          </>
        )}
      </section>

      {!hasEndpoint && benefits}

      {endpoint && access !== "ok" && (
        <section className="endpoint-card expired-card" aria-live="polite">
          <div ref={expiredMessage} tabIndex={-1} className="expired-message">
            <p>{access === "expired" ? t.expired : t.unauthorized}</p>
          </div>
          <button type="button" onClick={() => void createEndpoint()} disabled={isCreating}>
            {isCreating ? t.creating : t.create}
          </button>
          {createError}
        </section>
      )}

      {endpoint && access === "ok" && (
        <section className="endpoint-card" aria-labelledby="endpoint-heading">
          <div>
            <p className="eyebrow">{t.sendTo}</p>
            <h2 id="endpoint-heading" ref={cardHeading} tabIndex={-1}>{t.yourUrl}</h2>
          </div>
          <div className="url-row">
            <code>{endpoint.webhookUrl}</code>
            <button type="button" onClick={() => void copyWebhookUrl()}>{copied ? t.copied : t.copy}</button>
          </div>
          {urlNotice && <Alert stamp={urlNotice}>{noticeText(urlNotice)}</Alert>}
          <p className="muted">
            {format(storageAvailable ? t.expiresText : t.expiresBlocked, { date: formatDate(endpoint.expiresAt, language) })}
          </p>
          <p className="endpoint-stats">{format(t.stats, { count: requests.length })}</p>
          <div className="usage-example">
            <p className="eyebrow">{t.tryIt}</p>
            <p className="muted">{t.tryItText}</p>
            <pre>{`curl -X POST '${endpoint.webhookUrl}' \\\n  -H 'Content-Type: application/json' \\\n  -H 'X-Demo: webhook-inspector' \\\n  -d '{"hello":"world"}'`}</pre>
          </div>
          <div className="forget-action">
            {confirmingForget ? (
              <div
                className="forget-confirm"
                role="group"
                aria-labelledby="forget-confirm-text"
                onKeyDown={(event) => {
                  if (event.key === "Escape") cancelForget();
                }}
              >
                <p id="forget-confirm-text">{t.forgetConfirm}</p>
                <div className="forget-confirm-actions">
                  <button type="button" className="secondary" ref={cancelButton} onClick={cancelForget}>{t.cancel}</button>
                  <button type="button" className="danger" onClick={forgetEndpoint}>{t.forgetAction}</button>
                </div>
              </div>
            ) : (
              <button type="button" className="secondary" ref={forgetButton} onClick={() => setConfirmingForget(true)}>{t.forget}</button>
            )}
          </div>
        </section>
      )}

      {endpoint && access === "ok" && (
        <section className="inspector" aria-labelledby="inspector-heading">
          <div className="section-heading">
            <div>
              <p className="eyebrow">{t.requests}</p>
              <h2 id="inspector-heading">{t.capturedTraffic}</h2>
            </div>
            <button type="button" className="secondary" onClick={() => void loadRequests(endpoint)} disabled={isLoading}>
              {isLoading ? t.refreshing : t.refresh}
            </button>
          </div>
          {listNotice && <Alert stamp={listNotice}>{noticeText(listNotice)}</Alert>}
          {requests.length === 0 ? <p className="empty">{t.noRequests}</p> : (
            <div className="request-layout">
              <div className="request-column">
                <label className="search-label" htmlFor="request-search">{t.searchLabel}</label>
                <input id="request-search" className="request-search" value={requestSearch} onChange={(event) => setRequestSearch(event.target.value)} placeholder={t.searchPlaceholder} />
                <ol className="request-list">
                {filteredRequests.map((request) => (
                  <li key={request.id}>
                    <button type="button" data-request-id={request.id} className={selectedRequest?.id === request.id ? "request active" : "request"} onClick={() => void selectRequest(request)}>
                      <span className="method">{request.method}</span>
                      <span className="path">{displayPath(request)}</span>
                      <small>{formatDate(request.createdAt, language)} · {request.bodySize} B</small>
                    </button>
                  </li>
                ))}
                </ol>
                {filteredRequests.length === 0 && <p className="empty">{t.noMatches}</p>}
              </div>
              {selectedRequest && <RequestPanel key={selectedRequest.id} request={selectedRequest} endpointUrl={endpoint.webhookUrl} language={language} stacked={stacked} onBack={backToList} />}
            </div>
          )}
        </section>
      )}

      {hasEndpoint && (
        <>
          <section className="hero hero-below">
            {intro}
            {howItWorks}
          </section>
          {benefits}
        </>
      )}

      <footer className="site-footer">
        {t.footerBefore}<a href="https://mikrolyt.com">Mikrolyt</a>{t.footerAfter}
      </footer>
    </main>
    </>
  );
}

function RequestPanel({ request, endpointUrl, language, stacked, onBack }: { request: RequestDetail; endpointUrl: string; language: Language; stacked: boolean; onBack: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<{ kind: "body" | "curl" } | null>(null);
  const t = messages[language];
  const body = request.bodyText ?? (request.bodyBase64 ? `[base64]\n${request.bodyBase64}` : "");
  const curl = [`curl -X ${request.method} '${endpointUrl}'`, ...Object.entries(request.headers).filter(([name]) => !["host", "content-length"].includes(name)).map(([name, values]) => `  -H '${name}: ${values.join(", ")}'`), ...(body ? [`  --data-raw '${body.replaceAll("'", "'\\''")}'`] : [])].join(" \\\n");
  async function copy(value: string, kind: "body" | "curl") {
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      setCopyError({ kind });
      return;
    }
    setCopied(kind);
    window.setTimeout(() => setCopied(null), 1800);
  }
  // No body at all (for example GET): say so once, without the Base64 label.
  const emptyBody = request.bodyText === null ? request.bodyBase64 === "" : request.bodyText === "";
  return (
    // Stacked: focus goes to the heading and "Back to list" returns to the request. Side by side: a labelled, focusable scroll region.
    <article className="detail" id="detail-panel" role="region" aria-labelledby="detail-heading" tabIndex={stacked ? undefined : 0}>
      {stacked && <button type="button" className="secondary back-button" onClick={onBack}>{t.backToList}</button>}
      <h2 id="detail-heading" tabIndex={-1}><span className="method">{request.method}</span> <span className="path">{displayPath(request)}</span></h2>
      <p className="muted">{request.contentType ? <span className="content-type">{request.contentType}</span> : t.noContentType} · {request.bodySize} B · {formatDate(request.createdAt, language)}</p>
      <h3>{t.headers}</h3>
      <dl>
        {Object.entries(request.headers).map(([name, values]) => <div key={name}><dt>{name}</dt><dd>{values.join(", ")}</dd></div>)}
      </dl>
      <h3>{t.body}</h3>
      <div className="detail-actions">
        <button type="button" className="secondary" onClick={() => void copy(request.bodyText ?? request.bodyBase64, "body")}>{copied === "body" ? t.copied : t.copyBody}</button>
        <button type="button" className="secondary" onClick={() => void copy(curl, "curl")}>{copied === "curl" ? t.copied : t.copyCurl}</button>
      </div>
      {copyError && (
        <Alert stamp={copyError} as="div">
          <p>{t.copyTextFailed}</p>
          {copyError.kind === "curl" && <pre className="curl-fallback">{curl}</pre>}
        </Alert>
      )}
      {emptyBody ? <pre>{t.emptyBody}</pre> : request.bodyText !== null ? <pre>{request.bodyText}</pre> : <pre>{t.binaryBody}{`\n`}{request.bodyBase64}</pre>}
    </article>
  );
}
