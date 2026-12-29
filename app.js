import { fingerprint, mergeStates, normaliseState, stamp } from "./shared/merge.js";

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

const STORAGE_KEY = "deadline-workspace-v4";
const LEGACY_STORAGE_KEYS = ["deadline-workspace-v3"];
const SELECTED_NOTE_KEY = "deadline-selected-note";
const VIEW_KEY = "deadline-view";
const SPLIT_KEY = "deadline-split-v1";
const THEME_KEY = "deadline-theme";

const labels = {
  registration: "Registration",
  testRegistration: "Test registration",
  application: "Application",
  test: "Test date",
  reminder: "Reminder",
};
const categoryLabel = (category) => labels[category] || "Other";

const tablet_query = matchMedia("(max-width: 980px)");
const phone_query = matchMedia("(max-width: 620px)");
const coarse_pointer = matchMedia("(pointer: coarse)");

// ---------------------------------------------------------------- utilities

function readLocal(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key, value) {
  try {
    if (value == null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}
const nowISO = () => new Date().toISOString();
function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function el(tag, class_name, text) {
  const node = document.createElement(tag);
  if (class_name) node.className = class_name;
  if (text != null) node.textContent = text;
  return node;
}

function escapeHtml(value) {
  const node = document.createElement("div");
  node.textContent = value;
  return node.innerHTML.replace(/\n/g, "<br>");
}

function escapeAttr(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

// Only http(s) links are allowed. "example.com" becomes "https://example.com".
function cleanLink(value) {
  let link = String(value || "").trim();
  if (!link) return "";
  if (!/^[a-z][a-z\d+.-]*:/i.test(link)) link = `https://${link}`;
  try {
    const url = new URL(link);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : "";
  } catch {
    return "";
  }
}

// Notes are stored as HTML (lists + checklists). Everything outside a small
// allow-list is stripped before it is saved or shown, so a note can never run code.
const ALLOWED_TAGS = new Set([
  "DIV",
  "P",
  "BR",
  "UL",
  "OL",
  "LI",
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "S",
  "TABLE",
  "TBODY",
  "THEAD",
  "TR",
  "TH",
  "TD",
]);
const DROPPED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "FRAME",
  "OBJECT",
  "EMBED",
  "TEMPLATE",
  "SVG",
  "MATH",
  "NOSCRIPT",
  "TEXTAREA",
  "SELECT",
  "BUTTON",
  "INPUT",
  "LINK",
  "META",
  "IMG",
  "PICTURE",
  "VIDEO",
  "AUDIO",
  "SOURCE",
  "CANVAS",
  "FORM",
  "HEAD",
  "TITLE",
]);
const ALLOWED_CLASSES = new Set(["checklist", "checked"]);
function cleanNode(parent) {
  for (const node of [...parent.childNodes]) {
    if (node.nodeType === Node.TEXT_NODE) continue;
    if (node.nodeType !== Node.ELEMENT_NODE) {
      node.remove();
      continue;
    }
    const tag = node.tagName.toUpperCase();
    if (DROPPED_TAGS.has(tag)) {
      node.remove();
      continue;
    }
    cleanNode(node);
    if (!ALLOWED_TAGS.has(tag)) {
      node.replaceWith(...node.childNodes);
      continue;
    }
    for (const attribute of [...node.attributes])
      if (attribute.name !== "class") node.removeAttribute(attribute.name);
    const classes = [...node.classList].filter((name) => ALLOWED_CLASSES.has(name));
    if (classes.length) node.className = classes.join(" ");
    else node.removeAttribute("class");
  }
}

function sanitizeNoteHtml(html) {
  // <template> content is inert: nothing in it loads or runs while we clean it.
  const template = document.createElement("template");
  template.innerHTML = String(html || "");
  cleanNode(template.content);
  return template.innerHTML;
}

function toEditorHtml(value) {
  const text = String(value || "");
  return sanitizeNoteHtml(/<[a-z][\s\S]*>/i.test(text) ? text : escapeHtml(text));
}

function notePreview(note) {
  const template = document.createElement("template");
  template.innerHTML = toEditorHtml(note.body);
  const fragment = template.content;
  fragment.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
  fragment.querySelectorAll("div, p, li, ul, ol, tr, td, th").forEach((node) => {
    node.before("\n");
    node.append("\n");
  });
  const lines = (fragment.textContent || "").split("\n").map((line) => line.replace(/\s+/g, " ").trim());
  return lines.find((line) => line.length > 0) || "Empty note";
}

// ------------------------------------------------------------------ dates

function getToday() {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function dateFromISO(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return getToday();
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function daysAway(value) {
  return Math.round((dateFromISO(value) - getToday()) / 86400000);
}

function formatDate(value) {
  return dateFromISO(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function formatLongDate(value) {
  return dateFromISO(value).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
}

function formatTime(value) {
  const match = /^(\d{2}):(\d{2})/.exec(value || "");
  if (!match) return "";
  return new Date(2000, 0, 1, Number(match[1]), Number(match[2])).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatUpdated(value) {
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(
    new Date(stamp(value) || Date.now()),
  );
}

function countdownText(days) {
  if (days < 0) return "Past";
  if (days === 0) return "Now";
  return `${days}d`;
}

function spokenCountdown(days) {
  if (days < 0) return "Passed";
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return `${days} days remaining`;
}

function urgencyClass(days) {
  return days <= 3 ? "critical" : days <= 14 ? "warning" : "";
}

function dateGroup(value) {
  const days = daysAway(value);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days > 1 && days < 8) return "This week";
  return formatLongDate(value);
}

function setTodayLabel() {
  $("#today-label").textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date());
}

// ------------------------------------------------------------------ state

let state = loadState();
let selected_note_id = readLocal(SELECTED_NOTE_KEY); // per device, never synced

function loadState() {
  for (const key of [STORAGE_KEY, ...LEGACY_STORAGE_KEYS]) {
    const raw = readLocal(key);
    if (!raw) continue;
    try {
      return normaliseState(JSON.parse(raw));
    } catch {}
  }
  return normaliseState({});
}

function saveLocal() {
  writeLocal(STORAGE_KEY, JSON.stringify(state));
}

function findDeadline(id) {
  return state.deadlines.find((item) => item.id === id);
}

function findNote(id) {
  return state.notes.find((item) => item.id === id);
}

function markDeleted(id) {
  state.deleted[id] = nowISO();
}

function sortedNotes() {
  return [...state.notes].sort((a, b) => stamp(b.updatedAt) - stamp(a.updatedAt));
}

// Every local edit goes through here: save on this device right away, sync shortly after.
function changed(delay = 600) {
  saveLocal();
  queuePush(delay);
}

// ------------------------------------------------------------------- sync

const sync = {
  mode: "connecting",
  inFlight: false,
  again: false,
  pushTimer: null,
  retryTimer: null,
  retryDelay: 0,
};

class SyncError extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

async function api(method, body, { keepalive = false } = {}) {
  let response;
  try {
    response = await fetch("/api/state", {
      method,
      cache: "no-store",
      credentials: "same-origin",
      keepalive,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new SyncError("offline");
  }
  if (response.status === 401) throw new SyncError("locked");
  if (response.status === 404 || response.status === 503) throw new SyncError("unavailable");
  if (!response.ok) throw new SyncError("failed");
  try {
    return await response.json();
  } catch {
    throw new SyncError("unavailable");
  }
}

function showSyncStatus() {
  const fixed = {
    locked: "Locked",
    local: "On this device",
    offline: "Offline · saved here",
    connecting: "Connecting…",
  }[sync.mode];
  $("#save-status").textContent = fixed || (sync.inFlight || sync.pushTimer ? "Syncing…" : "Synced");
}

function queuePush(delay = 600) {
  clearTimeout(sync.pushTimer);
  sync.pushTimer = setTimeout(() => {
    sync.pushTimer = null;
    push();
  }, delay);
  showSyncStatus();
}

function finishRequest() {
  sync.inFlight = false;
  if (sync.again) {
    sync.again = false;
    queuePush(0);
  }
  showSyncStatus();
}

// PUT sends everything; the server merges and returns the combined result.
async function push({ keepalive = false } = {}) {
  if (sync.mode === "locked") return;
  if (sync.inFlight) {
    sync.again = true;
    return;
  }
  clearTimeout(sync.pushTimer);
  sync.pushTimer = null;
  sync.inFlight = true;
  showSyncStatus();
  try {
    applyServer(await api("PUT", { data: state }, { keepalive }));
  } catch (error) {
    handleSyncError(error);
  } finally {
    finishRequest();
  }
}

async function pull() {
  if (sync.mode === "locked" || sync.inFlight || sync.pushTimer) return;
  sync.inFlight = true;
  try {
    const result = await api("GET");
    applyServer(result);
    // This device has something the server doesn't (e.g. offline edits): send it.
    if (fingerprint(state) !== fingerprint(result.data)) sync.again = true;
  } catch (error) {
    handleSyncError(error);
  } finally {
    finishRequest();
  }
}

function applyServer(result) {
  const before = fingerprint(state);
  state = mergeStates(state, result.data);
  sync.mode = "online";
  sync.retryDelay = 0;
  clearTimeout(sync.retryTimer);
  saveLocal();
  if (fingerprint(state) !== before) renderAfterRemoteChange();
}

function handleSyncError(error) {
  const kind = error?.kind || "failed";
  if (kind === "locked") {
    sync.mode = "locked";
    showLock();
    return;
  }
  sync.mode = kind === "unavailable" ? "local" : "offline";
  sync.retryDelay = Math.min(60000, sync.retryDelay ? sync.retryDelay * 2 : 3000);
  clearTimeout(sync.retryTimer);
  sync.retryTimer = setTimeout(() => push(), kind === "unavailable" ? 60000 : sync.retryDelay);
}

// --------------------------------------------------------------- lock UI

function showLock() {
  const lock = $("#lock-screen");
  showSyncStatus();
  if (!lock.hidden) return;
  lock.hidden = false;
  $("#app-shell").inert = true;
  $("#lock-error").hidden = true;
  setTimeout(() => $("#lock-input").focus(), 60);
}

function hideLock() {
  $("#lock-screen").hidden = true;
  $("#app-shell").inert = false;
  $("#lock-input").value = "";
}
$("#lock-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = $("#lock-input");
  const error = $("#lock-error");
  const button = $("#lock-submit");
  const passphrase = input.value.trim();
  if (!passphrase) {
    input.focus();
    return;
  }
  button.disabled = true;
  button.textContent = "Checking…";
  error.hidden = true;
  try {
    const response = await fetch("/api/unlock", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passphrase }),
    });
    if (response.ok) {
      hideLock();
      sync.mode = "connecting";
      push();
      return;
    }
    error.textContent =
      response.status === 401
        ? "That passphrase isn't right."
        : response.status === 503
          ? "The server isn't set up yet (missing environment variables)."
          : "Something went wrong. Try again.";
  } catch {
    error.textContent = "Couldn't reach the server. Check your connection.";
  } finally {
    button.disabled = false;
    button.textContent = "Unlock";
  }
  error.hidden = false;
  input.select();
});

// ------------------------------------------------------------- deadlines

const expanded_ids = new Set();
let armed_id = null;
let needs_resort = false;
let resort_timer = null;
let pending_deadline_render = false;
let suppress_click_until = 0;
let rendered_day = getToday().getTime();

function sortKey(deadline) {
  return `${deadline.date || ""}T${deadline.category === "reminder" && deadline.time ? deadline.time : ""}`;
}

function subtitle(deadline) {
  if (deadline.category === "reminder")
    return deadline.time ? `Reminder · ${formatTime(deadline.time)}` : "Reminder";
  return deadline.institution || "Personal";
}

function itemElement(id) {
  return $(`.deadline-item[data-id="${CSS.escape(id)}"]`);
}

function updateDeadlineCount() {
  $("#deadline-count").textContent = `${state.deadlines.filter((d) => !d.complete).length} open`;
}

function setCountdown(element, deadline) {
  const days = daysAway(deadline.date);
  element.textContent = countdownText(days);
  element.title = spokenCountdown(days);
  element.className = `countdown ${deadline.complete ? "" : urgencyClass(days)}`.trim();
}

// Show or hide the fields that only make sense for reminders / other types.
function applyCategoryFields(container, category) {
  const is_reminder = category === "reminder";
  for (const field of $$("[data-only]", container))
    field.hidden = (field.dataset.only === "reminder") !== is_reminder;
}

// Don't yank an open edit form out from under you when a sync arrives.
function requestDeadlineRender() {
  if ($("#deadline-list .reminder-edit-form, #deadline-list .delete-confirm")) {
    pending_deadline_render = true;
    return;
  }
  renderDeadlines();
}

function renderDeadlines() {
  pending_deadline_render = false;
  rendered_day = getToday().getTime();
  updateDeadlineCount();
  const list = $("#deadline-list");
  list.replaceChildren();
  const sorted = [...state.deadlines].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  if (!sorted.length) {
    list.append(el("div", "empty-list", "No deadlines yet. Add one when you are ready."));
    armed_id = null;
    return;
  }
  let previous_group = "";
  for (const deadline of sorted.filter((d) => !d.complete)) {
    const group = dateGroup(deadline.date);
    if (group !== previous_group) {
      list.append(el("div", "date-group-label", group));
      previous_group = group;
    }
    list.append(buildDeadline(deadline));
  }
  const completed = sorted.filter((d) => d.complete);
  if (completed.length) {
    list.append(el("div", "date-group-label", `Completed · ${completed.length}`));
    for (const deadline of completed) list.append(buildDeadline(deadline));
  }
  const armed = armed_id && itemElement(armed_id);
  if (armed) armed.classList.add("is-armed");
  else armed_id = null;
}

function buildDeadline(deadline) {
  const id = deadline.id;
  const fragment = $("#deadline-template").content.cloneNode(true);
  const item = $(".deadline-item", fragment);
  const row = $(".deadline-row", fragment);
  const details = $(".deadline-details", fragment);

  item.dataset.id = id;
  item.classList.toggle("is-complete", Boolean(deadline.complete));
  const date = $(".deadline-date", fragment);
  date.textContent = formatDate(deadline.date);
  date.dateTime = deadline.date || "";
  $(".deadline-main strong", fragment).textContent = deadline.title || "Untitled";
  $(".deadline-main small", fragment).textContent = subtitle(deadline);
  const type = $(".deadline-type", fragment);
  type.textContent = categoryLabel(deadline.category);
  if (labels[deadline.category]) type.classList.add(deadline.category);
  setCountdown($(".countdown", fragment), deadline);

  renderDeadlineDetails(details, id);
  if (expanded_ids.has(id)) {
    details.hidden = false;
    item.classList.add("expanded");
  }
  row.setAttribute("aria-expanded", String(!details.hidden));

  row.addEventListener("click", (event) => {
    if (performance.now() < suppress_click_until || event.target.closest(".completion")) return;
    const open = details.hidden;
    details.hidden = !open;
    item.classList.toggle("expanded", open);
    row.setAttribute("aria-expanded", String(open));
    if (open) expanded_ids.add(id);
    else expanded_ids.delete(id);
  });
  $(".completion", fragment).addEventListener("click", (event) => {
    event.stopPropagation();
    if (performance.now() >= suppress_click_until) toggleComplete(id);
  });
  $(".swipe-delete", fragment).addEventListener("click", () => deleteDeadline(id));
  $(".row-delete", fragment).addEventListener("click", () => deleteDeadline(id));
  attachSwipe($(".deadline-slide", fragment), item);
  return fragment;
}

function renderDeadlineDetails(details, id) {
  const deadline = findDeadline(id);
  if (!deadline) return;
  details.replaceChildren();
  const header = el("div", "detail-header");
  const edit = el("button", "edit-reminder", "Edit");
  edit.type = "button";
  header.append(edit);
  details.append(header);
  const section = (label, content) => details.append(el("span", "detail-label", label), content);
  const text = (value) => el("div", "detail-text", value);

  if (deadline.category === "reminder") {
    if (deadline.time) section("Time", text(formatTime(deadline.time)));
    section("Notes", text(deadline.notes || "No notes yet."));
  } else {
    section("Details", text(deadline.details || "No extra details yet."));
    const href = cleanLink(deadline.link);
    let link;
    if (href) {
      link = el("a", "details-link", "Open resource ↗");
      link.href = href;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    } else {
      link = el("div", "detail-text", "No link added");
    }
    section("Link", link);
    section("Notes", text(deadline.notes || "No notes yet."));
  }
  edit.addEventListener("click", (event) => {
    event.stopPropagation();
    renderDeadlineEditor(details, id);
  });
}

function renderDeadlineEditor(details, id) {
  const deadline = findDeadline(id);
  if (!deadline) return;
  const options = Object.entries(labels)
    .map(
      ([value, label]) =>
        `<option value="${value}" ${deadline.category === value ? "selected" : ""}>${label}</option>`,
    )
    .join("");
  details.innerHTML = `<form class="reminder-edit-form">
    <label>Title<input name="title" value="${escapeAttr(deadline.title)}" required></label>
    <label>Date<input name="date" type="date" value="${escapeAttr(deadline.date)}" required></label>
    <label data-only="standard">Institution<input name="institution" value="${escapeAttr(deadline.institution)}"></label>
    <label data-only="reminder">Time <em>(optional)</em><input name="time" type="time" value="${escapeAttr(deadline.time)}"></label>
    <label>Type<select name="category">${options}</select></label>
    <label class="wide" data-only="standard">Details<textarea name="details">${escapeAttr(deadline.details)}</textarea></label>
    <label class="wide" data-only="standard">Link<input name="link" type="url" inputmode="url" autocapitalize="off" value="${escapeAttr(deadline.link)}" placeholder="https://"></label>
    <label class="wide">Notes<textarea name="notes">${escapeAttr(deadline.notes)}</textarea></label>
    <div class="reminder-form-actions"><button class="danger-button" type="button" data-action="delete">Delete</button><button class="text-button" type="button" data-action="cancel">Cancel</button><button class="primary-button" type="submit">Save changes</button></div>
  </form>`;
  const form = $("form", details);
  const category = $('[name="category"]', form);
  applyCategoryFields(form, category.value);
  category.addEventListener("change", () => applyCategoryFields(form, category.value));
  $('[data-action="cancel"]', form).addEventListener("click", () => {
    renderDeadlineDetails(details, id);
    if (pending_deadline_render) renderDeadlines();
  });
  $('[data-action="delete"]', form).addEventListener("click", () => renderDeadlineDeleteConfirm(details, id));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const values = new FormData(form);
    const read = (key) => String(values.get(key) || "").trim();
    if (!read("title") || !read("date")) return;
    let current = findDeadline(id);
    if (!current) {
      current = { id, complete: false };
      state.deadlines.push(current);
    }
    Object.assign(current, {
      title: read("title"),
      date: read("date"),
      institution: read("institution"),
      category: labels[read("category")] ? read("category") : "registration",
      time: read("time"),
      details: read("details"),
      link: cleanLink(read("link")),
      notes: read("notes"),
      updatedAt: nowISO(),
    });
    changed();
    renderDeadlines();
  });
}

function renderDeadlineDeleteConfirm(details, id) {
  const deadline = findDeadline(id);
  if (!deadline) return;
  details.replaceChildren();
  const box = el("div", "delete-confirm");
  const message = el("p", null, `This will permanently remove “${deadline.title}”.`);
  const actions = el("div", "reminder-form-actions");
  const keep = el("button", "text-button", "Keep it");
  const confirm = el("button", "primary-button delete-confirm-button", "Delete");
  keep.type = confirm.type = "button";
  actions.append(keep, confirm);
  box.append(el("span", "detail-label", "Delete deadline?"), message, actions);
  details.append(box);
  keep.addEventListener("click", () => renderDeadlineEditor(details, id));
  confirm.addEventListener("click", () => {
    state.deadlines = state.deadlines.filter((item) => item.id !== id);
    markDeleted(id);
    expanded_ids.delete(id);
    changed();
    renderDeadlines();
  });
}

function arm(item) {
  if (armed_id && armed_id !== item.dataset.id) disarm();
  armed_id = item.dataset.id;
  item.classList.add("is-armed");
}

function disarm() {
  if (!armed_id) return;
  itemElement(armed_id)?.classList.remove("is-armed");
  armed_id = null;
  if (needs_resort) scheduleResort();
}
// Completed items move to the bottom, but only after you've moved on, so the
// delete button that slides in after ticking something still works.
function scheduleResort() {
  clearTimeout(resort_timer);
  resort_timer = setTimeout(() => {
    if (armed_id) return;
    needs_resort = false;
    requestDeadlineRender();
  }, 320);
}

function toggleComplete(id) {
  const deadline = findDeadline(id);
  if (!deadline) return;
  const item = itemElement(id);
  disarm();
  deadline.complete = !deadline.complete;
  deadline.updatedAt = nowISO();
  changed();
  updateDeadlineCount();
  if (item) {
    item.classList.toggle("is-complete", deadline.complete);
    setCountdown($(".countdown", item), deadline);
  }
  needs_resort = true;
  if (deadline.complete && item) arm(item);
  else scheduleResort();
}

function deleteDeadline(id) {
  const item = itemElement(id);
  if (armed_id === id) armed_id = null;
  state.deadlines = state.deadlines.filter((d) => d.id !== id);
  markDeleted(id);
  expanded_ids.delete(id);
  changed();
  updateDeadlineCount();
  if (!item) {
    requestDeadlineRender();
    return;
  }
  item.style.height = `${item.offsetHeight}px`;
  item.classList.add("is-removing");
  item.getBoundingClientRect();
  item.style.height = "0px";
  setTimeout(requestDeadlineRender, 240);
}

// Swipe left on a row (touch / pen) to reveal Delete.
function attachSwipe(slide, item) {
  let gesture = null;
  const swipeWidth = () =>
    Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--swipe-width")) || 56;
  slide.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" || !event.isPrimary) return;
    gesture = { x: event.clientX, y: event.clientY, id: event.pointerId, swiping: false, dx: 0 };
  });
  slide.addEventListener("pointermove", (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const dx = event.clientX - gesture.x;
    const dy = event.clientY - gesture.y;
    if (!gesture.swiping) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
        gesture = null;
        return;
      }
      if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy)) return;
      gesture.swiping = true;
      try {
        slide.setPointerCapture(event.pointerId);
      } catch {}
      slide.style.transition = "none";
    }
    gesture.dx = dx;
    const width = swipeWidth();
    slide.style.transform = `translateX(${Math.max(-width * 1.35, Math.min(0, dx))}px)`;
  });
  const finish = (event) => {
    if (!gesture || event.pointerId !== gesture.id) return;
    const { swiping, dx } = gesture;
    gesture = null;
    if (!swiping) return;
    slide.style.transition = "";
    slide.style.transform = "";
    suppress_click_until = performance.now() + 400;
    if (dx < -swipeWidth() / 2) arm(item);
  };
  slide.addEventListener("pointerup", finish);
  slide.addEventListener("pointercancel", finish);
}

function refreshCountdowns() {
  setTodayLabel();
  // New day: date groups ("Today", "Tomorrow", …) shift, so rebuild properly.
  if (getToday().getTime() !== rendered_day) {
    requestDeadlineRender();
    return;
  }
  for (const item of $$(".deadline-item")) {
    const deadline = findDeadline(item.dataset.id);
    const countdown = $(".countdown", item);
    if (deadline && countdown) setCountdown(countdown, deadline);
  }
}

// ----------------------------------------------------------- add-deadline

const add_fields = ["title", "date", "institution", "time", "details", "link", "notes"];
function openAddForm() {
  if (tablet_query.matches) setView("deadlines");
  const form = $("#deadline-form");
  form.hidden = false;
  $("#sheet-backdrop").hidden = false;
  $("#deadline-form-error").hidden = true;
  $("#show-deadline-form").setAttribute("aria-expanded", "true");
  applyCategoryFields(form, $("#new-deadline-category").value);
  $("#new-deadline-title").focus();
}

function closeAddForm() {
  $("#deadline-form").hidden = true;
  $("#sheet-backdrop").hidden = true;
  $("#show-deadline-form").setAttribute("aria-expanded", "false");
}

function addDeadline() {
  const value = (name) => $(`#new-deadline-${name}`).value.trim();
  const error = $("#deadline-form-error");
  if (!value("title") || !value("date")) {
    error.textContent = !value("title") ? "Give it a title." : "Pick a date.";
    error.hidden = false;
    $(`#new-deadline-${value("title") ? "date" : "title"}`).focus();
    return;
  }
  const category = $("#new-deadline-category").value;
  state.deadlines.push({
    id: uid(),
    title: value("title"),
    date: value("date"),
    category: labels[category] ? category : "registration",
    institution: value("institution"),
    time: value("time"),
    details: value("details"),
    link: cleanLink(value("link")),
    notes: value("notes"),
    complete: false,
    updatedAt: nowISO(),
  });
  changed();
  renderDeadlines();
  closeAddForm();
  for (const name of add_fields) $(`#new-deadline-${name}`).value = "";
}

// ------------------------------------------------------------------ notes

let pending_editor_render = false;

function editorFocused() {
  const active = document.activeElement;
  return Boolean(active) && Boolean(active.closest?.("#editor-content")) && active.id !== "note-back";
}

function buildNoteRow(note) {
  const row = el("button", "note-row");
  row.type = "button";
  row.dataset.id = note.id;
  row.classList.toggle("active", note.id === selected_note_id);
  row.append(el("strong", null, note.title || "Untitled note"), el("small", null, notePreview(note)));
  row.addEventListener("click", () => selectNote(note.id));
  return row;
}

function renderNoteList() {
  $("#note-rows").replaceChildren(...sortedNotes().map(buildNoteRow));
}
// While typing, only touch the one row that changed.
function updateNoteRow(note) {
  const rows = $("#note-rows");
  const row = $(`.note-row[data-id="${CSS.escape(note.id)}"]`, rows);
  if (!row) {
    renderNoteList();
    return;
  }
  $("strong", row).textContent = note.title || "Untitled note";
  $("small", row).textContent = notePreview(note);
  if (rows.firstElementChild !== row) rows.prepend(row);
}

function renderEditor() {
  pending_editor_render = false;
  const note = findNote(selected_note_id);
  $("#editor-empty").hidden = Boolean(note);
  $("#editor-content").hidden = !note;
  const title = $("#note-title");
  const body = $("#note-body");
  if (!note) {
    title.value = "";
    body.replaceChildren();
    $("#note-date").textContent = "";
    setNotesMode("list");
    return;
  }
  if (title.value !== (note.title || "")) title.value = note.title || "";
  const html = toEditorHtml(note.body);
  if (body.innerHTML !== html) body.innerHTML = html;
  $("#note-date").textContent = `Edited ${formatUpdated(note.updatedAt)}`;
  resetDeleteNoteButton();
}

function selectNote(id) {
  selected_note_id = id;
  writeLocal(SELECTED_NOTE_KEY, id);
  for (const row of $$(".note-row")) row.classList.toggle("active", row.dataset.id === id);
  renderEditor();
  setNotesMode("editor");
}

function createNote(title) {
  const note = { id: uid(), title, body: "", updatedAt: nowISO() };
  state.notes.push(note);
  changed();
  renderNoteList();
  selectNote(note.id);
  $("#note-body").focus();
}

function updateActiveNote(property, value) {
  const note = findNote(selected_note_id);
  if (!note) return;
  note[property] = value;
  note.updatedAt = nowISO();
  changed(900);
  updateNoteRow(note);
  $("#note-date").textContent = "Edited just now";
}

function saveNoteBody() {
  updateActiveNote("body", sanitizeNoteHtml($("#note-body").innerHTML));
}

let delete_note_timer = null;
function resetDeleteNoteButton() {
  clearTimeout(delete_note_timer);
  const button = $("#delete-note");
  button.textContent = "Delete";
  button.classList.remove("is-confirming");
}
// Two taps to delete, so a stray tap on a phone can't nuke a note.
function deleteActiveNote() {
  const id = selected_note_id;
  if (!id) return;
  const button = $("#delete-note");
  if (!button.classList.contains("is-confirming")) {
    button.textContent = "Tap again to delete";
    button.classList.add("is-confirming");
    delete_note_timer = setTimeout(resetDeleteNoteButton, 3000);
    return;
  }
  resetDeleteNoteButton();
  state.notes = state.notes.filter((note) => note.id !== id);
  markDeleted(id);
  changed();
  selected_note_id = phone_query.matches ? null : sortedNotes()[0]?.id || null;
  writeLocal(SELECTED_NOTE_KEY, selected_note_id);
  renderNoteList();
  renderEditor();
}

function selectedLists(editor) {
  const selection = window.getSelection();
  if (!selection?.rangeCount) return [];
  const range = selection.getRangeAt(0);
  return [...editor.querySelectorAll("ul")].filter((list) => range.intersectsNode(list));
}

function toggleList(checklist) {
  const editor = $("#note-body");
  editor.focus();
  const before = selectedLists(editor);
  if (checklist && before.length && before.some((list) => !list.classList.contains("checklist"))) {
    before.forEach((list) => list.classList.add("checklist"));
    saveNoteBody();
    return;
  }
  document.execCommand("insertUnorderedList");
  if (checklist) selectedLists(editor).forEach((list) => list.classList.add("checklist"));
  saveNoteBody();
}

const EMPTY_CELL = "<br>";

function currentCell() {
  const anchor = window.getSelection()?.anchorNode;
  const element = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
  const cell = element?.closest("td, th");
  return cell && $("#note-body").contains(cell) ? cell : null;
}

function placeCaret(cell) {
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function tableHtml(rows, columns) {
  const row = (tag) => `<tr>${`<${tag}>${EMPTY_CELL}</${tag}>`.repeat(columns)}</tr>`;
  return `<table><tbody>${row("th")}${row("td").repeat(rows - 1)}</tbody></table><div><br></div>`;
}

function insertTable() {
  $("#note-body").focus();
  document.execCommand("insertHTML", false, tableHtml(3, 3));
  const cell = $("#note-body table th");
  if (cell) placeCaret(cell);
  saveNoteBody();
}

function newCell(tag) {
  const cell = document.createElement(tag);
  cell.innerHTML = EMPTY_CELL;
  return cell;
}

function addRow(cell, above = false) {
  const row = cell.parentElement;
  const added = row.cloneNode(false);
  for (let i = 0; i < row.cells.length; i++) added.append(newCell("td"));
  const keep_header_first = above && row.rowIndex === 0 && row.cells[0].tagName === "TH";
  if (above && !keep_header_first) row.before(added);
  else row.after(added);
  return added.cells[Math.min(cell.cellIndex, added.cells.length - 1)];
}

function addColumn(cell, left = false) {
  const index = cell.cellIndex;
  for (const row of cell.closest("table").rows) {
    const reference = row.cells[index];
    const added = newCell(reference.tagName.toLowerCase());
    if (left) reference.before(added);
    else reference.after(added);
  }
  return left ? cell.previousElementSibling : cell.nextElementSibling;
}

function setRowTag(row, tag) {
  for (const old of [...row.cells]) {
    if (old.tagName.toLowerCase() === tag) continue;
    const next = document.createElement(tag);
    next.innerHTML = old.innerHTML;
    old.replaceWith(next);
  }
}

function moveRow(cell, offset) {
  const row = cell.parentElement;
  const table = cell.closest("table");
  const has_header = table.rows[0].cells[0].tagName === "TH";
  const neighbour = offset < 0 ? row.previousElementSibling : row.nextElementSibling;
  if (!neighbour) return cell;
  if (offset < 0) neighbour.before(row);
  else neighbour.after(row);
  [...table.rows].forEach((item, index) => setRowTag(item, index === 0 && has_header ? "th" : "td"));
  return row.cells[Math.min(cell.cellIndex, row.cells.length - 1)];
}

function moveColumn(cell, offset) {
  const index = cell.cellIndex;
  const target = index + offset;
  const rows = [...cell.closest("table").rows];
  if (target < 0 || target >= rows[0].cells.length) return cell;
  for (const row of rows) {
    const moving = row.cells[index];
    const neighbour = row.cells[target];
    if (offset < 0) neighbour.before(moving);
    else neighbour.after(moving);
  }
  return cell.parentElement.cells[target];
}

function deleteRow(cell) {
  const row = cell.parentElement;
  const target = (row.nextElementSibling || row.previousElementSibling)?.cells[
    Math.min(cell.cellIndex, row.cells.length - 1)
  ];
  row.remove();
  return target;
}

function deleteColumn(cell) {
  const index = cell.cellIndex;
  const target = cell.nextElementSibling || cell.previousElementSibling;
  for (const row of cell.closest("table").rows) row.cells[index].remove();
  return target;
}

function toggleHeader(cell) {
  const first = cell.closest("table").rows[0];
  const tag = first.cells[0].tagName === "TH" ? "td" : "th";
  for (const old of [...first.cells]) {
    const next = document.createElement(tag);
    next.innerHTML = old.innerHTML;
    old.replaceWith(next);
  }
  return first.cells[Math.min(cell.cellIndex, first.cells.length - 1)];
}

function deleteTable(cell) {
  const table = cell.closest("table");
  const next = table.nextElementSibling;
  table.remove();
  if (next) {
    const range = document.createRange();
    range.selectNodeContents(next);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  return null;
}

function runTableAction(action) {
  const cell = currentCell();
  if (!cell) return;
  const table = cell.closest("table");
  const last_row = table.rows.length === 1;
  const last_column = cell.parentElement.cells.length === 1;
  const actions = {
    "add-row-above": (c) => addRow(c, true),
    "add-row-below": (c) => addRow(c),
    "move-row-up": (c) => moveRow(c, -1),
    "move-row-down": (c) => moveRow(c, 1),
    "del-row": last_row ? deleteTable : deleteRow,
    "add-col-left": (c) => addColumn(c, true),
    "add-col-right": (c) => addColumn(c),
    "move-col-left": (c) => moveColumn(c, -1),
    "move-col-right": (c) => moveColumn(c, 1),
    "del-col": last_column ? deleteTable : deleteColumn,
    header: toggleHeader,
    "del-table": deleteTable,
  };
  const target = actions[action](cell);
  if (target) placeCaret(target);
  saveNoteBody();
  updateTableTools();
}

function updateTableTools() {
  $("#table-actions").hidden = !currentCell();
}

function cellAt(cell, row_offset) {
  const table = cell.closest("table");
  const row = table.rows[cell.parentElement.rowIndex + row_offset];
  return row ? row.cells[Math.min(cell.cellIndex, row.cells.length - 1)] : null;
}

function caretAtCellEdge(cell, down) {
  const selection = window.getSelection();
  if (!selection.rangeCount || !selection.isCollapsed) return false;
  const rect = selection.getRangeAt(0).getClientRects()[0];
  if (!rect) return true;
  const box = cell.getBoundingClientRect();
  return down ? rect.bottom >= box.bottom - 12 : rect.top <= box.top + 12;
}

function handleTableKeys(event) {
  const cell = currentCell();
  if (!cell) return;
  if (event.key === "Tab") {
    event.preventDefault();
    const cells = [...cell.closest("table").querySelectorAll("th, td")];
    const index = cells.indexOf(cell) + (event.shiftKey ? -1 : 1);
    if (index < 0) return;
    if (index < cells.length) {
      placeCaret(cells[index]);
      return;
    }
    placeCaret(addRow(cell.parentElement.cells[0]));
    saveNoteBody();
  } else if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    let target = cellAt(cell, 1);
    if (!target) {
      target = addRow(cell);
      saveNoteBody();
    }
    placeCaret(target);
  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && !event.shiftKey) {
    const down = event.key === "ArrowDown";
    const target = caretAtCellEdge(cell, down) ? cellAt(cell, down ? 1 : -1) : null;
    if (!target) return;
    event.preventDefault();
    placeCaret(target);
  }
}

function insertRowAt(table, index) {
  const rows = [...table.rows];
  const added = document.createElement("tr");
  for (let i = 0; i < rows[0].cells.length; i++) added.append(newCell("td"));
  if (index >= rows.length) rows[rows.length - 1].after(added);
  else rows[index].before(added);
}

function insertColumnAt(table, index) {
  for (const row of table.rows) {
    const cells = row.cells;
    const added = newCell(cells[0].tagName.toLowerCase());
    if (index >= cells.length) cells[cells.length - 1].after(added);
    else cells[index].before(added);
  }
}

function removeRowAt(table, index) {
  if (table.rows.length === 1) table.remove();
  else table.rows[index].remove();
}

function removeColumnAt(table, index) {
  if (table.rows[0].cells.length === 1) table.remove();
  else for (const row of table.rows) row.cells[index].remove();
}

function moveRowTo(table, from, to) {
  const rows = [...table.rows];
  const has_header = rows[0].cells[0].tagName === "TH";
  const row = rows[from];
  const reference = rows[to];
  if (reference === row) return;
  if (reference) reference.before(row);
  else rows[rows.length - 1].after(row);
  [...table.rows].forEach((item, index) => setRowTag(item, index === 0 && has_header ? "th" : "td"));
}

function moveColumnTo(table, from, to) {
  for (const row of table.rows) {
    const cells = [...row.cells];
    const reference = cells[to];
    if (reference === cells[from]) continue;
    if (reference) reference.before(cells[from]);
    else cells[cells.length - 1].after(cells[from]);
  }
}

const table_ui = document.createElement("div");
table_ui.id = "table-ui";
document.body.append(table_ui);
let table_ui_key = "";
let table_drag = null;
let last_pointer = null;
const GRIP_ICON =
  '<svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true" fill="currentColor"><circle cx="3" cy="2" r="1"/><circle cx="7" cy="2" r="1"/><circle cx="3" cy="5" r="1"/><circle cx="7" cy="5" r="1"/><circle cx="3" cy="8" r="1"/><circle cx="7" cy="8" r="1"/></svg>';

function tableMetrics(table) {
  const rows = [...table.rows].map((row) => row.getBoundingClientRect());
  const cols = [...table.rows[0].cells].map((cell) => cell.getBoundingClientRect());
  return {
    box: table.getBoundingClientRect(),
    rows,
    cols,
    rowEdges: [rows[0].top, ...rows.map((r) => r.bottom)],
    colEdges: [cols[0].left, ...cols.map((c) => c.right)],
  };
}

function indexAt(ranges, start, end, point) {
  return ranges.findIndex((range) => point >= range[start] && point <= range[end]);
}

function nearestEdge(edges, point, from) {
  const index = edges.findIndex((edge, i) => i >= from && Math.abs(edge - point) <= 7);
  return index;
}

function hoverTarget(x, y) {
  if ($("#editor-content").hidden) return null;
  const tables = [...$("#note-body").querySelectorAll("table")];
  for (const [position, table] of tables.entries()) {
    const box = table.getBoundingClientRect();
    if (!box.width || x < box.left - 48 || x > box.right + 6 || y < box.top - 30 || y > box.bottom + 8)
      continue;
    const metrics = tableMetrics(table);
    const header = table.rows[0].cells[0].tagName === "TH";
    const in_columns = x >= box.left && x <= box.right;
    const in_rows = y >= box.top && y <= box.bottom;
    const row_edge =
      x < box.left + 18 && y >= box.top - 7 ? nearestEdge(metrics.rowEdges, y, header ? 1 : 0) : -1;
    const col_edge = y < box.top + 14 && x >= box.left - 7 ? nearestEdge(metrics.colEdges, x, 0) : -1;
    const row = in_rows ? indexAt(metrics.rows, "top", "bottom", y) : -1;
    const column = in_columns ? indexAt(metrics.cols, "left", "right", x) : -1;
    return { table, position, metrics, header, rowEdge: row_edge, colEdge: col_edge, row, column };
  }
  return null;
}

function uiButton(class_name, content, title, x, y, on_click) {
  const button = el("button", `tui-btn ${class_name}`);
  button.type = "button";
  button.innerHTML = content;
  button.title = title;
  button.setAttribute("aria-label", title);
  button.style.left = `${x}px`;
  button.style.top = `${y}px`;
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("mousedown", (event) => event.preventDefault());
  if (on_click) button.addEventListener("click", on_click);
  return button;
}

function uiLine(left, top, width, height, class_name) {
  const line = el("div", class_name);
  Object.assign(line.style, {
    left: `${left}px`,
    top: `${top}px`,
    width: `${width}px`,
    height: `${height}px`,
  });
  return line;
}

function finishTableEdit() {
  saveNoteBody();
  table_ui_key = "";
  refreshTableUi();
}

function renderTableUi(target) {
  table_ui.replaceChildren();
  if (!target) return;
  const { table, metrics, header, rowEdge, colEdge, row, column } = target;
  const { box, rows, cols, rowEdges, colEdges } = metrics;
  const clip = $("#note-body").getBoundingClientRect();
  const visible = (value) => value >= clip.top && value <= clip.bottom;
  if (rowEdge >= 0) {
    const y = rowEdges[rowEdge];
    if (visible(y)) {
      table_ui.append(uiLine(box.left, y - 1, box.width, 2, "tui-line"));
      table_ui.append(
        uiButton("tui-add", "+", "Insert row here", box.left - 28, y - 9, () => {
          insertRowAt(table, rowEdge);
          finishTableEdit();
        }),
      );
    }
  } else if (row >= 0) {
    const y = (rows[row].top + rows[row].bottom) / 2 - 8;
    if (visible(y + 8)) {
      if (!(header && row === 0)) {
        const grip = uiButton("tui-grip", GRIP_ICON, "Drag to move row", box.left - 38, y);
        grip.addEventListener("pointerdown", (event) => startTableDrag(event, "row", table, row));
        table_ui.append(grip);
      }
      table_ui.append(
        uiButton("tui-delete", "×", "Delete row", box.left - 19, y, () => {
          removeRowAt(table, row);
          finishTableEdit();
        }),
      );
    }
  }
  if (colEdge >= 0) {
    const x = colEdges[colEdge];
    if (visible(box.top)) {
      table_ui.append(uiLine(x - 1, box.top, 2, box.height, "tui-line"));
      table_ui.append(
        uiButton("tui-add", "+", "Insert column here", x - 9, box.top - 28, () => {
          insertColumnAt(table, colEdge);
          finishTableEdit();
        }),
      );
    }
  } else if (column >= 0 && visible(box.top)) {
    const x = (cols[column].left + cols[column].right) / 2;
    const grip = uiButton("tui-grip", GRIP_ICON, "Drag to move column", x - 18, box.top - 26);
    grip.addEventListener("pointerdown", (event) => startTableDrag(event, "column", table, column));
    table_ui.append(
      grip,
      uiButton("tui-delete", "×", "Delete column", x + 1, box.top - 26, () => {
        removeColumnAt(table, column);
        finishTableEdit();
      }),
    );
  }
}

function refreshTableUi() {
  if (table_drag) return;
  const target = last_pointer ? hoverTarget(last_pointer.x, last_pointer.y) : null;
  const box = target?.metrics.box;
  const key = target
    ? [
        target.position,
        target.rowEdge,
        target.colEdge,
        target.row,
        target.column,
        Math.round(box.left),
        Math.round(box.top),
        Math.round(box.width),
        Math.round(box.height),
      ].join("|")
    : "";
  if (key === table_ui_key) return;
  table_ui_key = key;
  renderTableUi(target);
}

function startTableDrag(event, kind, table, index) {
  event.preventDefault();
  table_drag = { kind, table, index, target: index };
  document.documentElement.classList.add("table-dragging");
  const stop = () => {
    window.removeEventListener("pointermove", update);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", cancel);
    document.documentElement.classList.remove("table-dragging");
    table_drag = null;
    table_ui_key = "";
  };
  const update = (move_event) => updateTableDrag(move_event, stop);
  const end = () => {
    const drag = table_drag;
    stop();
    if (drag?.table.isConnected && drag.target !== drag.index && drag.target !== drag.index + 1) {
      if (drag.kind === "row") moveRowTo(drag.table, drag.index, drag.target);
      else moveColumnTo(drag.table, drag.index, drag.target);
      saveNoteBody();
    }
    table_ui.replaceChildren();
    refreshTableUi();
  };
  const cancel = () => {
    stop();
    table_ui.replaceChildren();
  };
  window.addEventListener("pointermove", update);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", cancel);
  updateTableDrag(event, stop);
}

function updateTableDrag(event, stop) {
  const drag = table_drag;
  if (!drag) return;
  if (!drag.table.isConnected) {
    stop();
    table_ui.replaceChildren();
    return;
  }
  const { box, rows, cols, rowEdges, colEdges } = tableMetrics(drag.table);
  const header = drag.table.rows[0].cells[0].tagName === "TH";
  table_ui.replaceChildren();
  if (drag.kind === "row") {
    const centres = rows.map((rect) => (rect.top + rect.bottom) / 2);
    drag.target = Math.max(header ? 1 : 0, centres.filter((centre) => centre < event.clientY).length);
    const source = rows[drag.index];
    table_ui.append(uiLine(box.left, source.top, box.width, source.height, "tui-ghost"));
    if (drag.target !== drag.index && drag.target !== drag.index + 1)
      table_ui.append(uiLine(box.left, rowEdges[drag.target] - 1, box.width, 2, "tui-line"));
  } else {
    const centres = cols.map((rect) => (rect.left + rect.right) / 2);
    drag.target = centres.filter((centre) => centre < event.clientX).length;
    const source = cols[drag.index];
    table_ui.append(uiLine(source.left, box.top, source.width, box.height, "tui-ghost"));
    if (drag.target !== drag.index && drag.target !== drag.index + 1)
      table_ui.append(uiLine(colEdges[drag.target] - 1, box.top, 2, box.height, "tui-line"));
  }
}

function pastedTableHtml(event) {
  const html = event.clipboardData?.getData("text/html");
  if (!html || !/<table[\s>]/i.test(html)) return "";
  const template = document.createElement("template");
  template.innerHTML = html;
  const table = template.content.querySelector("table");
  if (!table) return "";
  const clean = sanitizeNoteHtml(table.outerHTML);
  const holder = document.createElement("template");
  holder.innerHTML = clean;
  holder.content.querySelectorAll("td, th").forEach((cell) => {
    if (!cell.textContent.trim() && !cell.querySelector("br")) cell.innerHTML = EMPTY_CELL;
  });
  return `${holder.innerHTML}<div><br></div>`;
}

function renderAfterRemoteChange() {
  requestDeadlineRender();
  renderNoteList();
  // Never replace the note you're typing in; catch up once you leave it.
  if (editorFocused()) pending_editor_render = true;
  else renderEditor();
}

// ------------------------------------------------------------ layout/views

function setView(view) {
  const workspace = $("#workspace");
  workspace.dataset.view = view;
  writeLocal(VIEW_KEY, view);
  for (const tab of $$(".tab")) tab.setAttribute("aria-pressed", String(tab.dataset.view === view));
}

function setNotesMode(mode) {
  $("#notes-panel").dataset.mode = mode;
}

function setPanelHidden(name, hidden) {
  const panels = {
    notes: ["notes-hidden", "#notes-panel", "#toggle-notes", "notes"],
    deadlines: ["deadlines-hidden", ".tracker-panel", "#toggle-deadlines", "deadlines"],
  };
  const [class_name, panel_selector, toggle_selector, label] = panels[name];
  const toggle = $(toggle_selector);
  const panel = $(panel_selector);
  $("#workspace").classList.toggle(class_name, hidden);
  toggle.setAttribute("aria-pressed", String(hidden));
  toggle.setAttribute("aria-label", `${hidden ? "Show" : "Hide"} ${label}`);
  toggle.setAttribute("title", `${hidden ? "Show" : "Hide"} ${label}`);
  panel.inert = hidden;
  panel.setAttribute("aria-hidden", String(hidden));
}

function setNotesHidden(hidden) {
  setPanelHidden("notes", hidden);
}

function togglePanel(name) {
  const other = name === "notes" ? "deadlines" : "notes";
  const workspace = $("#workspace");
  const hide = !workspace.classList.contains(`${name}-hidden`);
  setPanelHidden(name, hide);
  if (hide && workspace.classList.contains(`${other}-hidden`)) setPanelHidden(other, false);
}

// On phones, size the app to the *visible* area so the keyboard never covers it.
function syncViewport() {
  const root = document.documentElement;
  const viewport = window.visualViewport;
  if (!viewport || !tablet_query.matches) {
    root.style.removeProperty("--app-height");
    root.style.removeProperty("--app-offset");
    return;
  }
  root.style.setProperty("--app-height", `${Math.round(viewport.height)}px`);
  root.style.setProperty("--app-offset", `${Math.round(viewport.offsetTop)}px`);
}

function updateKeyboardState() {
  const active = document.activeElement;
  const typing =
    coarse_pointer.matches &&
    active?.matches?.('input:not([type="date"]):not([type="time"]), textarea, [contenteditable="true"]');
  document.documentElement.classList.toggle("keyboard-open", Boolean(typing));
}

function applyTheme(theme) {
  const root = document.documentElement;
  const toggle = $("#toggle-theme");
  const label = theme === "dark" ? "Switch to light mode" : "Switch to dark mode";
  root.dataset.theme = theme;
  toggle.setAttribute("aria-label", label);
  toggle.setAttribute("title", label);
  $('meta[name="theme-color"]').setAttribute(
    "content",
    getComputedStyle(root).getPropertyValue("--paper").trim(),
  );
}

function switchTheme() {
  const root = document.documentElement;
  const next = root.dataset.theme === "dark" ? "light" : "dark";
  root.classList.add("theme-switching");
  applyTheme(next);
  writeLocal(THEME_KEY, next);
  getComputedStyle(root).opacity;
  requestAnimationFrame(() => root.classList.remove("theme-switching"));
}

function currentSplit() {
  return Number.parseFloat(getComputedStyle($("#workspace")).getPropertyValue("--tracker-width")) || 56;
}

function setSplit(value) {
  const workspace = $("#workspace");
  const available = workspace.getBoundingClientRect().width;
  if (!available) return;
  const minimum = Math.max(38, (420 / available) * 100);
  const maximum = Math.min(68, 100 - (428 / available) * 100);
  const split = Math.max(minimum, Math.min(maximum, value));
  workspace.style.setProperty("--tracker-width", `${split}%`);
  $("#resize-handle").setAttribute("aria-valuenow", String(Math.round(split)));
  writeLocal(SPLIT_KEY, String(split));
}

function setSplitFromPointer(client_x) {
  const bounds = $("#workspace").getBoundingClientRect();
  setSplit(((client_x - bounds.left) / bounds.width) * 100);
}

// ---------------------------------------------------------------- events

$("#show-deadline-form").addEventListener("click", () =>
  $("#deadline-form").hidden ? openAddForm() : closeAddForm(),
);
$("#cancel-deadline").addEventListener("click", closeAddForm);
$("#sheet-backdrop").addEventListener("click", closeAddForm);
$("#deadline-form").addEventListener("submit", (event) => {
  event.preventDefault();
  addDeadline();
});
$("#new-deadline-category").addEventListener("change", (event) =>
  applyCategoryFields($("#deadline-form"), event.target.value),
);
$("#toggle-theme").addEventListener("click", switchTheme);
$("#toggle-notes").addEventListener("click", () => togglePanel("notes"));
$("#toggle-deadlines").addEventListener("click", () => togglePanel("deadlines"));
for (const tab of $$(".tab")) tab.addEventListener("click", () => setView(tab.dataset.view));

document.addEventListener(
  "pointerdown",
  (event) => {
    if (armed_id && !event.target.closest(".swipe-delete")) disarm();
  },
  true,
);
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  disarm();
  if (!$("#deadline-form").hidden) closeAddForm();
});

$("#new-note-field").addEventListener("keydown", (event) => {
  const field = event.currentTarget;
  if (event.key !== "Enter" || event.isComposing || !field.value.trim()) return;
  event.preventDefault();
  const title = field.value.trim();
  field.value = "";
  createNote(title);
});
$("#note-back").addEventListener("click", () => {
  document.activeElement?.blur?.();
  setNotesMode("list");
});
$("#note-title").addEventListener("input", (event) => updateActiveNote("title", event.target.value));
$("#note-body").addEventListener("input", saveNoteBody);
$("#note-body").addEventListener("paste", (event) => {
  const table = pastedTableHtml(event);
  if (table) {
    event.preventDefault();
    document.execCommand("insertHTML", false, table);
    saveNoteBody();
    return;
  }
  // Paste as plain text: no hidden styles or markup from other apps.
  const text = event.clipboardData?.getData("text/plain");
  if (text == null) return;
  event.preventDefault();
  document.execCommand("insertText", false, text);
});
$("#note-body").addEventListener("click", (event) => {
  const item = event.target.closest(".checklist li");
  if (!item || !$("#note-body").contains(item)) return;
  if (event.clientX - item.getBoundingClientRect().left > 30) return;
  event.preventDefault();
  item.classList.toggle("checked");
  saveNoteBody();
});
$("#editor-content").addEventListener("focusout", () => {
  setTimeout(() => {
    if (pending_editor_render && !editorFocused()) renderEditor();
  }, 0);
});
for (const [id, checklist] of [
  ["bullet-list", false],
  ["checklist", true],
]) {
  const button = $(`#${id}`);
  // Keep the caret in the note when tapping a format button.
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => toggleList(checklist));
}
$("#delete-note").addEventListener("click", deleteActiveNote);
$("#insert-table").addEventListener("pointerdown", (event) => event.preventDefault());
$("#insert-table").addEventListener("mousedown", (event) => event.preventDefault());
$("#insert-table").addEventListener("click", insertTable);
for (const button of $$("[data-table]")) {
  button.addEventListener("pointerdown", (event) => event.preventDefault());
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", () => runTableAction(button.dataset.table));
}
$("#note-body").addEventListener("keydown", handleTableKeys);
$("#note-body").addEventListener("input", () => {
  table_ui_key = "";
  refreshTableUi();
});
document.addEventListener("mousemove", (event) => {
  if (event.target.closest?.("#table-ui")) return;
  last_pointer = { x: event.clientX, y: event.clientY };
  refreshTableUi();
});
document.documentElement.addEventListener("mouseleave", () => {
  last_pointer = null;
  refreshTableUi();
});
document.addEventListener(
  "scroll",
  () => {
    table_ui_key = "";
    refreshTableUi();
  },
  true,
);
window.addEventListener("resize", () => {
  table_ui_key = "";
  refreshTableUi();
});
document.addEventListener("selectionchange", updateTableTools);

const resize_handle = $("#resize-handle");
resize_handle.addEventListener("pointerdown", (event) => {
  if (tablet_query.matches) return;
  resize_handle.classList.add("is-resizing");
  resize_handle.setPointerCapture(event.pointerId);
  setSplitFromPointer(event.clientX);
});
resize_handle.addEventListener("pointermove", (event) => {
  if (resize_handle.hasPointerCapture(event.pointerId)) setSplitFromPointer(event.clientX);
});
resize_handle.addEventListener("pointerup", (event) => {
  if (resize_handle.hasPointerCapture(event.pointerId)) resize_handle.releasePointerCapture(event.pointerId);
  resize_handle.classList.remove("is-resizing");
});
resize_handle.addEventListener("keydown", (event) => {
  if (!["ArrowLeft", "ArrowRight"].includes(event.key)) return;
  event.preventDefault();
  setSplit(currentSplit() + (event.key === "ArrowLeft" ? -2 : 2));
});

tablet_query.addEventListener("change", () => {
  if (tablet_query.matches) {
    setPanelHidden("notes", false);
    setPanelHidden("deadlines", false);
  }
  syncViewport();
});
window.visualViewport?.addEventListener("resize", syncViewport);
window.visualViewport?.addEventListener("scroll", syncViewport);
document.addEventListener("focusin", updateKeyboardState);
document.addEventListener("focusout", () => setTimeout(updateKeyboardState, 60));

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") {
    refreshCountdowns();
    pull();
  } else if (sync.pushTimer) {
    // Leaving the page with unsent edits: send them now.
    push({ keepalive: JSON.stringify(state).length < 60000 });
  }
});
window.addEventListener("online", () => push());

// ------------------------------------------------------------------ start

applyTheme(document.documentElement.dataset.theme || "light");
setTodayLabel();
setView(tablet_query.matches ? readLocal(VIEW_KEY) || "deadlines" : "deadlines");
setNotesMode("list");
const stored_split = Number.parseFloat(readLocal(SPLIT_KEY));
if (Number.isFinite(stored_split) && !tablet_query.matches) setSplit(stored_split);
if (selected_note_id && !findNote(selected_note_id)) selected_note_id = null;
syncViewport();
renderDeadlines();
renderNoteList();
renderEditor();
showSyncStatus();
pull();
setInterval(refreshCountdowns, 60000);
setInterval(() => {
  if (document.visibilityState === "visible" && sync.mode === "online") pull();
}, 10000);
