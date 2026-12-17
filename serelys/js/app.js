import { html, render, useState, useEffect, useMemo } from '../vendor/preact-htm.js';
import { createStore } from './store.js';
import { computeAll, ficheView, monthCycle, currentLaunchStep, weekMails, prospectionSettings, WEEKDAYS, WHEN } from './engine.js';
import { parisNow, fmtDate, fmtShort, day, diffDays, addDays, mondayOf } from './dates.js';
import { migrate } from './migrate.js';
import { processInbox } from './inbox.js';
import { mergeSettings, CLIENT_COLORS } from './catalog.js';
import { Icon, TaskRow, Sheet, Field, Input, Select, Toast, Check, RoutineCard } from './ui.js';
import { ClientsScreen } from './screens/clients.js';
import { MoneyScreen } from './screens/money.js';
import { CardsScreen } from './screens/cards.js';
import { SettingsScreen } from './screens/settings.js';
import { LaunchSummary } from './screens/launch.js';

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const nowISO = () => new Date().toISOString();

let store;
let migrating = false;
let sorting = false;
let toastTimer = null;

function derive(items) {
  const vals = (k) => Object.entries(items[k] || {}).map(([id, d]) => ({ ...d, id }));
  return {
    clients: vals('client'),
    prospects: vals('prospect'),
    manualTasks: vals('manual'),
    taskState: items.task || {},
    invoiceState: items.invoice || {},
    settings: items.settings?.main || {},
    cards: vals('card'),
    launch: vals('launch'),
    recurring: vals('recurring'),
    posts: vals('post'),
    reperes: vals('repere'),
    push: vals('push'),
    inbox: vals('inbox'),
    system: items.system || {},
  };
}

// ---------------------------------------------------------------- Connexion

function Login({ onDone }) {
  const [email, setEmail] = useState('');
  const [pw, setPw] = useState('');
  const [code, setCode] = useState('');
  const [mode, setMode] = useState('login');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (fn) => {
    setBusy(true); setErr('');
    try {
      const r = await fn();
      if (r?.ok) onDone(); else if (r?.mfa) setMode('mfa'); else if (r?.confirm) setErr('Compte créé. Ouvre le mail de confirmation reçu, clique sur le lien, puis reviens te connecter ici.');
    } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  useEffect(() => { store.session().then((r) => r.mfa && setMode('mfa')); }, []);
  return html`<div class="login">
    <img class="logo" src="icons/icon-192.png" alt="" />
    <h1 class="center" style="font-size:30px;font-weight:800">Serelys</h1>
    <p class="center muted" style="margin-bottom:26px">Mon espace privé</p>
    <div class="card">
      ${mode === 'mfa' ? html`
        <p style="margin-bottom:14px">Tape le code à 6 chiffres affiché par ton appli de codes (double authentification).</p>
        <${Field} label="Code"><input class="input" inputmode="numeric" autocomplete="one-time-code" value=${code} onInput=${(e) => setCode(e.target.value)} /></${Field}>
        <button class="btn primary block" disabled=${busy} onClick=${() => go(() => store.mfaVerifyLogin(code))}>Valider</button>
        <button class="btn ghost block" onClick=${async () => { await store.signOut(); setMode('login'); }}>Changer de compte</button>`
      : html`
        <${Field} label="Adresse mail"><input class="input" type="email" autocomplete="username" value=${email} onInput=${(e) => setEmail(e.target.value)} /></${Field}>
        <${Field} label="Mot de passe"><input class="input" type="password" autocomplete=${mode === 'signup' ? 'new-password' : 'current-password'} value=${pw} onInput=${(e) => setPw(e.target.value)}
          onKeyDown=${(e) => e.key === 'Enter' && go(() => (mode === 'signup' ? store.signUp(email, pw) : store.signIn(email, pw)))} /></${Field}>
        ${mode === 'signup'
          ? html`<button class="btn primary block" disabled=${busy} onClick=${() => go(() => store.signUp(email, pw))}>Créer mon compte</button>
                 <button class="btn ghost block" onClick=${() => setMode('login')}>J’ai déjà un compte</button>`
          : html`<button class="btn primary block" disabled=${busy} onClick=${() => go(() => store.signIn(email, pw))}>Me connecter</button>
                 ${new URLSearchParams(location.search).has('inscription') ? html`<button class="btn ghost block small" onClick=${() => setMode('signup')}>Première fois ? Créer mon compte</button>` : null}`}`}
      ${err ? html`<div class="warn" style="margin-top:12px">${err}</div>` : null}
    </div>
  </div>`;
}

// ---------------------------------------------------------------- Aujourd'hui

const DAY_SHORT = ['lun', 'mar', 'mer', 'jeu', 'ven', 'sam', 'dim'];

// Fiches du jour : une fiche par jour, construite toute seule. On peut ouvrir les autres jours à l'avance.
function TodayScreen({ S, all, today, act, openSettings, banners }) {
  const [sel, setSel] = useState(today);
  useEffect(() => setSel(today), [today]);
  const monday = mondayOf(sel);
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const fiche = useMemo(() => {
    const f = ficheView(all, sel, today);
    const every = [...f.late, ...f.items];
    // Ordre fixe : rendez-vous, routine, lancement, puis le reste
    return { ...f,
      events: every.filter((t) => t.time),
      routineDaily: f.items.filter((t) => t.group === 'routine' && !t.time),
      routineOther: f.items.filter((t) => t.routine && t.group !== 'routine' && !t.time),
      launchItems: every.filter((t) => t.launch && !t.time),
      lateRest: f.late.filter((t) => !t.time && !t.launch && !t.routine),
      rest: f.items.filter((t) => !t.time && !t.routine && !t.launch) };
  }, [all, sel, today]);
  const count = (d) => ficheView(all, d, today).remaining.length;
  const isToday = sel === today;
  const cyc = monthCycle(today);
  const wm = weekMails(all.ctx, sel);
  const ps = prospectionSettings(all.ctx.settings);
  const prospUrl = ps.url || all.ctx.settings.libraryUrl;
  const row = (t) => html`<${TaskRow} key=${t.key} t=${t} today=${today} act=${act} day=${sel} />`;
  return html`<div class="screen">
    <div class="topbar"><div><div class="sub">${fmtDate(today)}</div><h1>${isToday ? 'Aujourd’hui' : 'Ma semaine'}</h1></div>
      <button class="icon-btn" onClick=${openSettings} aria-label="Réglages"><${Icon} name="gear" /></button></div>
    ${banners}
    <div class="card" style="padding:12px">
      <div class="spread" style="margin-bottom:8px">
        <button class="icon-btn" style="width:38px;height:38px" onClick=${() => setSel(addDays(monday, -7))} aria-label="Semaine précédente"><${Icon} name="back" size=${18} /></button>
        <b class="small">Semaine du ${fmtShort(monday)}</b>
        <button class="icon-btn" style="width:38px;height:38px;transform:scaleX(-1)" onClick=${() => setSel(addDays(monday, 7))} aria-label="Semaine suivante"><${Icon} name="back" size=${18} /></button>
      </div>
      <div class="days">${week.map((d, i) => { const n = count(d); return html`
        <button class=${`dayb ${d === sel ? 'on' : ''} ${d === today ? 'now' : ''}`} onClick=${() => setSel(d)} aria-pressed=${d === sel} aria-label=${fmtDate(d)}>
          <span>${DAY_SHORT[i]}</span><b>${Number(d.slice(8))}</b><em>${n || ''}</em></button>`; })}</div>
      ${!week.includes(today) ? html`<button class="btn small ghost block" style="margin-top:8px" onClick=${() => setSel(today)}>Revenir à aujourd’hui</button>` : null}
    </div>
    ${isToday && currentLaunchStep(all.launch) ? html`<${LaunchSummary} all=${all} act=${act} />` : null}
    ${isToday && all.mode === 'clientes' ? html`<div class="card">
      <h2><${Icon} name="leaf" size=${20} /> Où j’en suis ce mois-ci</h2>
      <div class="cycle">${cyc.phases.map((p) => html`<div class=${`ph ${cyc.phase === p.id ? 'on' : ''}`}>${p.label}<b>${p.range}</b></div>`)}</div>
      <div class="track" aria-label=${`Jour ${cyc.day} sur ${cyc.last}`}><span style=${`width:${(cyc.day / cyc.last) * 100}%`}></span></div>
      <div class="small muted" style="margin-top:8px">Jour ${cyc.day} sur ${cyc.last}</div>
    </div>` : null}
    ${wm.enabled && sel >= mondayOf(today) && sel <= addDays(mondayOf(today), 6) ? html`<div class="card flat">
      <div class="spread"><h2 style="margin:0"><${Icon} name="prospect" size=${20} /> Prospection</h2><b>${wm.sent}/${wm.goal} mails</b></div>
      <div class="progress"><span style=${`width:${Math.min(100, wm.goal ? (wm.sent / wm.goal) * 100 : 0)}%`}></span></div>
      <div class="small muted" style="margin-top:6px">${wm.missing ? `Il en manque ${wm.missing} cette semaine (${ps.mode === 'bloc' ? `en un bloc le ${WEEKDAYS[(ps.blocDay || 1) - 1]}` : '5 par jour'}).` : 'Objectif de la semaine atteint. Bravo !'}</div>
      ${prospUrl ? html`<a class="btn small block" style="margin-top:10px" href=${prospUrl} target="_blank" rel="noopener"><${Icon} name="link" size=${16} /> Ouvrir Ma prospection (Bibliothèque)</a>`
        : html`<button class="btn small ghost block" style="margin-top:8px" onClick=${openSettings}>Ajouter le lien de ma Bibliothèque (Réglages › Prospection)</button>`}
    </div>` : null}
    ${[6, 0].includes(new Date(`${sel}T12:00:00Z`).getUTCDay()) ? html`<div class="banner info"><${Icon} name="leaf" /> Jour souple : pas de fiche obligatoire. Ce qui est listé peut attendre lundi.</div>` : null}
    <div class="section-title"><span>${isToday ? 'Ma fiche du jour' : `Fiche du ${fmtDate(sel)}`}</span>${fiche.total ? html`<span>${fiche.done}/${fiche.total}</span>` : null}</div>
    ${fiche.total ? html`<div class="progress" style="margin:-4px 6px 14px"><span style=${`width:${Math.round((fiche.done / fiche.total) * 100)}%`}></span></div>` : null}
    <div key=${`rdv-${sel}`}>${fiche.events.map(row)}</div>
    ${fiche.routineDaily.length || fiche.routineOther.length ? html`<div class="section-title" style="margin-top:8px"><span>Ma routine</span></div>` : null}
    <div key=${`routine-${sel}`}>
      ${fiche.routineDaily.length ? html`<${RoutineCard} items=${fiche.routineDaily} act=${act} />` : null}
      ${fiche.routineOther.map(row)}
    </div>
    ${fiche.launchItems.length ? html`<div class="section-title" style="margin-top:8px"><span>Mon lancement</span></div>` : null}
    <div key=${`lancement-${sel}`}>${fiche.launchItems.map(row)}</div>
    ${fiche.lateRest.length || fiche.rest.length ? html`<div class="section-title" style="margin-top:8px"><span>Le reste</span></div>` : null}
    ${fiche.lateRest.length ? html`<div class="small" style="margin:0 6px 8px;font-weight:800;color:var(--rose-d)">En retard (pas cochées les jours d’avant)</div>` : null}
    <div key=${`retard-${sel}`}>${fiche.lateRest.map(row)}</div>
    <div key=${`reste-${sel}`}>${fiche.rest.map(row)}</div>
    ${fiche.ongoing.length ? html`<div class="section-title" style="margin-top:8px"><span>Toujours en cours</span><span>${fiche.ongoing.length}</span></div>
      <div class="small muted" style="margin:-4px 6px 10px">Pas encore cochées : elles seront encore là ce jour-là si je ne les fais pas avant.</div>` : null}
    <div key=${`encours-${sel}`}>${fiche.ongoing.map(row)}</div>
    ${!fiche.total && !fiche.ongoing.length ? html`<div class="empty">${isToday ? 'Rien à faire aujourd’hui. Profites-en !' : sel < today ? 'Rien ce jour-là.' : 'Rien de prévu ce jour-là.'}</div>` : null}
    ${fiche.total && !fiche.remaining.length && isToday ? html`<div class="empty">Tout est coché. Belle journée !</div>` : null}
    <button class="btn small ghost block" style="margin-top:6px" onClick=${() => act.openRecurring()}>Gérer mes tâches récurrentes</button>
    <button class="fab" onClick=${() => act.editManual(null)} aria-label="Ajouter une tâche"><${Icon} name="plus" size=${28} stroke=${2.6} /></button>
  </div>`;
}

function ManualTaskSheet({ S, task, today, onClose, onSave, onDelete }) {
  const [t, setT] = useState(task || { title: '', date: today, time: '', clientId: '', notes: '' });
  const set = (k) => (v) => setT({ ...t, [k]: v });
  const clients = S.clients.filter((c) => !c.archived);
  return html`<${Sheet} title=${task ? 'Modifier la tâche' : 'Nouvelle tâche'} onClose=${onClose}>
    <${Field} label="Quoi ?"><${Input} value=${t.title} onChange=${set('title')} placeholder="Ex. Appeler la directrice" autofocus /></${Field}>
    <div class="row"><div class="grow"><${Field} label="Date"><${Input} type="date" value=${day(t.date || today)} onChange=${set('date')} /></${Field}></div>
      <div style="width:42%"><${Field} label="Heure (facultatif)"><${Input} type="time" value=${t.time} onChange=${set('time')} /></${Field}></div></div>
    <${Field} label="Cliente (facultatif)"><${Select} value=${t.clientId} onChange=${set('clientId')} empty="Aucune" options=${clients.map((c) => [c.id, c.name])} /></${Field}>
    <${Field} label="Note"><textarea class="input" value=${t.notes} onInput=${(e) => set('notes')(e.target.value)}></textarea></${Field}>
    <button class="btn primary block" disabled=${!t.title.trim()} onClick=${() => onSave(t)}>Enregistrer</button>
    ${task ? html`<button class="btn ghost block" style="margin-top:8px" onClick=${onDelete}>Supprimer cette tâche</button>` : null}
  </${Sheet}>`;
}

// « Pas maintenant… » : passer une fois, ou choisir à partir de quand la tâche revient
function ManageTaskSheet({ t, all, act, onClose }) {
  const ref = t.ruleRef;
  const rule = ref ? (all.ctx.config[ref.list] || []).find((r) => r.id === ref.id) : null;
  const cur = rule ? (rule.when || (rule.clientsOnly ? 'clientes' : '')) : null;
  const done = (fn) => async () => { await fn(); onClose(); };
  return html`<${Sheet} title="Pas maintenant" onClose=${onClose}>
    <p style="margin-bottom:14px"><b>${t.title}</b></p>
    <button class="btn block" style="margin-bottom:10px" onClick=${done(() => act.skipTask(t))}>Passer cette fois</button>
    <p class="small muted" style="margin:0 4px 14px">Elle disparaît de mes fiches. Elle reviendra à sa prochaine date${t.ruleRef?.list === 'yearlyRules' ? ' (l’an prochain)' : ''}.</p>
    ${rule ? html`<h3>Quand me la proposer ?</h3>
      ${Object.entries(WHEN).map(([k, label]) => html`<button class=${`btn block small ${cur === k ? 'primary' : 'ghost'}`} style="margin-bottom:8px"
        onClick=${done(async () => { await act.setRuleWhen(ref, k); act.say(k === 'jamais' ? 'Tâche mise en pause' : `C’est noté : ${label.toLowerCase()}`); })}>${label}</button>`)}
      <p class="small muted" style="margin:4px 4px 0">Modifiable à tout moment dans Réglages › Mes règles.</p>` : null}
    ${t.recurringId && !rule ? html`<button class="btn block ghost" style="margin-bottom:8px" onClick=${done(() => act.pauseRecurring(t.recurringId))}>Mettre en pause cette tâche récurrente</button>
      <button class="btn block ghost small" onClick=${done(() => act.openRecurring())}>Changer sa fréquence ou la condition</button>` : null}
  </${Sheet}>`;
}

// ---------------------------------------------------------------- Application

const TABS = [
  ['today', 'Aujourd’hui', 'today'], ['clients', 'Clientes', 'clients'], ['money', 'Mon argent', 'money'], ['cards', 'Par cœur', 'cards'],
];

function App() {
  const [, force] = useState(0);
  const [authed, setAuthed] = useState(store.demo ? true : null);
  // L'ancien onglet « Prospection » est maintenant dans « Clientes »
  const [tab, setTabRaw] = useState(() => { const h = location.hash.slice(1).split('/')[0] || 'today'; return h === 'prospects' ? 'clients' : h; });
  const [clientsView, setClientsView] = useState(() => (location.hash.slice(1).startsWith('prospects') ? 'prospects' : 'clients'));
  const setTab = (id) => { if (id === 'prospects') { setClientsView('prospects'); setTabRaw('clients'); } else setTabRaw(id); };
  const [managed, setManaged] = useState(null);
  const [clientId, setClientId] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [manual, setManual] = useState(undefined);
  const [toast, setToast] = useState('');
  const [today, setToday] = useState(parisNow().date);

  useEffect(() => store.subscribe(() => force((x) => x + 1)), []);
  useEffect(() => { if (!store.demo) store.session().then((r) => setAuthed(!!r.ok)); }, []);
  useEffect(() => { if (authed) store.load(); }, [authed]);
  useEffect(() => { const i = setInterval(() => setToday(parisNow().date), 60000); return () => clearInterval(i); }, []);
  useEffect(() => { location.hash = tab === 'clients' && clientsView === 'prospects' ? 'prospects' : tab; window.scrollTo(0, 0); }, [tab, clientId, settingsOpen, clientsView]);

  const S = useMemo(() => derive(store.items), [store.items]);
  const settings = mergeSettings(S.settings);
  useEffect(() => {
    // Mise à jour de la structure des données (sauvegarde d'abord), seulement après un chargement complet
    if (!authed || migrating || !(store.demo || store.status.lastSync)) return;
    const writes = migrate(store.items, today);
    if (!writes.length) return;
    migrating = true;
    (async () => { for (const w of writes) await store.put(w.kind, w.id, w.data); })().finally(() => { migrating = false; });
  }, [authed, store.status.lastSync]);

  // Ce qui est arrivé du site ou de Zapier : rangé tout seul dans ma prospection, mes clientes et ma fiche
  useEffect(() => {
    if (!authed || sorting || migrating || !(store.demo || store.status.lastSync)) return;
    if (!Object.values(store.items.inbox || {}).some((d) => !d.done)) return;
    const writes = processInbox(store.items, today, uid);
    if (!writes.length) return;
    sorting = true;
    (async () => { for (const w of writes) await store.put(w.kind, w.id, w.data); })().finally(() => { sorting = false; });
  }, [authed, store.status.lastSync, store.items.inbox]);

  const all = useMemo(() => computeAll(S, today, { monthsAhead: 3 }), [S, today]);

  const say = (m) => { setToast(m); clearTimeout(toastTimer); toastTimer = setTimeout(() => setToast(''), 3000); };
  // Le petit message disparaît quand je change de page
  useEffect(() => { clearTimeout(toastTimer); setToast(''); }, [tab, clientId, settingsOpen]);

  const act = {
    store, S, all, today, say, uid,
    async toggle(t) {
      if (t.prosp) { await act.setMails(t, t.done ? 0 : t.target); return; }
      if (t.recurringId === 'routine-post' && !t.done) { await act.publishPost(t); return; }
      if (t.launchId) {
        const done = !t.done;
        await act.saveStep(t.launchId, { done, doneAt: done ? nowISO() : null });
        if (done) say('Bravo ! Étape suivante sur ta fiche.');
        return;
      }
      if (t.kind === 'invoice') {
        const inv = all.invoices.find((i) => i.key === t.invoiceKey);
        if (inv && inv.status === 'a_envoyer') { await act.setInvoice(inv, 'envoyee'); say('Facture marquée envoyée'); }
        return;
      }
      const st = S.taskState[t.stateKey] || {};
      const done = !t.done;
      await store.put('task', t.stateKey, { ...st, done, doneAt: done ? nowISO() : null, title: t.title, clientId: t.clientId || null });
      if (done) say('Bravo, c’est fait !');
    },
    async toggleItem(t, id) {
      const st = S.taskState[t.stateKey] || {};
      const items = { ...(st.items || {}), [id]: !st.items?.[id] };
      const allDone = (t.items || []).every((i) => items[i.id]);
      await store.put('task', t.stateKey, { ...st, items, done: allDone ? true : st.done && allDone, doneAt: allDone ? (st.doneAt || nowISO()) : null, title: t.title, clientId: t.clientId || null });
    },
    async answer(t, val) {
      const st = S.taskState[t.stateKey] || {};
      await store.put('task', t.stateKey, { ...st, answer: val, answeredAt: val ? today : null, doneAt: val ? nowISO() : null, title: t.title, clientId: t.clientId });
      if (val === 'non') say('Relance ajoutée pour aujourd’hui');
    },
    async setInvoice(inv, status, extra = {}) {
      const cur = S.invoiceState[inv.key] || {};
      const next = { ...cur, status, ...extra };
      if (status === 'a_envoyer') { delete next.sentAt; delete next.paidAt; delete next.amount; delete next.parrainageUsed; }
      else {
        next.sentAt = next.sentAt || extra.sentAt || today;
        if (typeof next.amount !== 'number') { next.amount = inv.amount; next.parrainageUsed = inv.parrainageUsed || 0; }
        if (status === 'payee') next.paidAt = extra.paidAt || next.paidAt || today; else delete next.paidAt;
      }
      await store.put('invoice', inv.key, next);
    },
    openSettings(section) { setSettingsOpen(section || true); },
    openTab(id) { setTab(id); setSettingsOpen(false); },
    async copy(text, msg) {
      try { await navigator.clipboard.writeText(text); say(msg || 'Copié'); } catch { say('Copie impossible : sélectionne le texte à la main.'); }
    },
    async publishPost(t) {
      await act.saveSettings({ postCursor: (S.settings.postCursor || 0) + 1 });
      const st = S.taskState[t.stateKey] || {};
      await store.put('task', t.stateKey, { ...st, done: true, doneAt: nowISO(), title: t.title });
      say('Publié ! Le post suivant sera prêt mardi prochain.');
    },
    async snooze(t) {
      const st = S.taskState[t.stateKey] || {};
      const tomorrow = addDays(today, 1);
      await store.put('task', t.stateKey, { ...st, snoozedUntil: tomorrow, title: t.title, clientId: t.clientId || null });
      say('C’est noté pour demain');
    },
    async setMails(t, n) { await store.put('task', `pm:${t.date}`, { sent: Math.max(0, n) }); if (n >= t.target) say('Bravo, objectif du jour atteint !'); },
    openRecurring() { setSettingsOpen('recurring'); },
    manageTask(t) { setManaged(t); },
    async skipTask(t) {
      const st = S.taskState[t.stateKey] || {};
      await store.put('task', t.stateKey, { ...st, skipped: true, skippedAt: today, title: t.title, clientId: t.clientId || null });
      say('Passée pour cette fois');
    },
    async setRuleWhen(ref, when) {
      const over = S.settings.config || {};
      const cur = over[ref.list] || [];
      const found = cur.find((x) => x.id === ref.id);
      const patch = { when: when || '', clientsOnly: false };
      await act.saveSettings({ config: { ...over, [ref.list]: found ? cur.map((x) => (x.id === ref.id ? { ...x, ...patch } : x)) : [...cur, { id: ref.id, ...patch }] } });
    },
    async pauseRecurring(id) {
      const r = S.recurring.find((x) => x.id === id);
      if (r) await store.put('recurring', id, { ...r, id: undefined, disabled: true });
      say('Tâche mise en pause (Réglages › Mes tâches récurrentes pour la reprendre)');
    },
    async saveStep(id, patch) { const cur = S.launch.find((x) => x.id === id) || {}; await store.put('launch', id, { ...cur, id: undefined, ...patch }); },
    async addStep(label) { const order = Math.max(0, ...S.launch.map((x) => x.order || 0)) + 1; await store.put('launch', uid(), { label, order, done: false }); },
    async deleteStep(id) { await store.remove('launch', id); },
    openClient(id) { setTab('clients'); setClientsView('clients'); setClientId(id); setSettingsOpen(false); },
    editManual(id) { setManual(id === null ? null : S.manualTasks.find((m) => m.id === id)); },
    async saveClient(c) { await store.put('client', c.id, { ...c, id: undefined }); },
    newClientColor() {
      const used = S.clients.map((c) => c.color);
      return CLIENT_COLORS.find((c) => !used.includes(c)) || CLIENT_COLORS[S.clients.length % CLIENT_COLORS.length];
    },
    async saveSettings(patch) { await store.put('settings', 'main', { ...S.settings, ...patch }); },
  };

  if (authed === null) return html`<div class="login"><img class="logo" src="icons/icon-192.png" alt="" /></div>`;
  if (!authed) return html`<${Login} onDone=${() => setAuthed(true)} />`;

  // Bandeaux d'alerte
  const st = store.status;
  const hb = S.system.heartbeat?.at;
  const hbAge = hb ? (Date.now() - new Date(hb).getTime()) / 3600000 : null;
  const banners = html`
    ${store.demo ? html`<div class="banner info"><${Icon} name="alert" /> Mode démo : les données restent dans ce navigateur.</div>` : null}
    ${st.paused ? html`<div class="banner warn"><${Icon} name="alert" /><div>Je n’arrive pas à joindre ta base Supabase : elle est peut-être en pause. Va sur supabase.com › ton projet › bouton « Restore project ». Tes données ne sont pas perdues. En attendant, tu vois ta dernière copie.</div></div>`
      : st.error && st.online ? html`<div class="banner warn"><${Icon} name="alert" /> Problème de synchronisation : ${st.error}. Tes modifications sont gardées et seront renvoyées.</div>` : null}
    ${!st.online ? html`<div class="banner info"><${Icon} name="alert" /> Pas de connexion : tes modifications seront envoyées au retour du réseau.</div>` : null}
    ${!store.demo && hbAge !== null && hbAge > 26 ? html`<div class="banner warn"><${Icon} name="alert" /><div>Attention : le programme des notifications n’a pas tourné depuis ${Math.round(hbAge / 24) || 1} jour(s). Ta base risque de se mettre en veille. Ouvre Réglages › Notifications pour voir quoi faire.</div></div>` : null}
    ${!store.demo && st.lastSync && !S.push.length ? html`<div class="banner info" onClick=${() => setSettingsOpen(true)}><${Icon} name="bell" /> Active les notifications sur ce téléphone : Réglages › Notifications.</div>` : null}`;

  let screen;
  const openSettings = () => setSettingsOpen(true);
  if (settingsOpen) screen = html`<${SettingsScreen} S=${S} settings=${settings} all=${all} today=${today} act=${act} initial=${typeof settingsOpen === 'string' ? settingsOpen : null} onBack=${() => setSettingsOpen(false)} />`;
  else if (tab === 'today') screen = html`<${TodayScreen} S=${S} all=${all} today=${today} act=${act} openSettings=${openSettings} banners=${banners} />`;
  else if (tab === 'clients') screen = html`<${ClientsScreen} S=${S} all=${all} today=${today} act=${act} clientId=${clientId} setClientId=${setClientId} openSettings=${openSettings} settings=${settings} view=${clientsView} setView=${setClientsView} />`;
  else if (tab === 'money') screen = html`<${MoneyScreen} S=${S} all=${all} today=${today} act=${act} openSettings=${openSettings} />`;
  else screen = html`<${CardsScreen} S=${S} act=${act} openSettings=${openSettings} />`;

  return html`${screen}
    <nav class="tabs"><div class="tabs-in">${TABS.map(([id, label, icon]) => html`
      <button class=${`tab ${tab === id && !settingsOpen ? 'on' : ''}`} onClick=${() => { setTab(id); setSettingsOpen(false); if (id === 'clients') setClientId(null); }} aria-current=${tab === id ? 'page' : null}>
        <${Icon} name=${icon} /><span>${label}</span></button>`)}</div></nav>
    ${managed ? html`<${ManageTaskSheet} t=${managed} all=${all} act=${act} onClose=${() => setManaged(null)} />` : null}
    ${manual !== undefined ? html`<${ManualTaskSheet} S=${S} task=${manual && { ...manual, date: day(manual.date), time: manual.date?.slice(11, 16) || '' }} today=${today}
      onClose=${() => setManual(undefined)}
      onSave=${async (t) => { const id = manual?.id || uid(); await store.put('manual', id, { title: t.title.trim(), date: t.time ? `${day(t.date)}T${t.time}` : day(t.date), clientId: t.clientId || null, notes: t.notes || '' }); setManual(undefined); say('Tâche ajoutée'); }}
      onDelete=${async () => { await store.remove('manual', manual.id); setManual(undefined); }} />` : null}
    <${Toast} msg=${toast} />`;
}

// Mise à jour automatique : si une nouvelle version est publiée, l'appli se recharge
// d'elle-même quand on la rouvre (pas besoin de la réinstaller).
async function currentVersion() {
  try { const r = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' }); return (await r.json()).version; } catch { return null; }
}
async function watchUpdates() {
  const loaded = await currentVersion();
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || !loaded) return;
    const v = await currentVersion();
    if (v && v !== loaded) location.reload();
  });
}

export async function start() {
  watchUpdates();
  store = await createStore();
  if (store.demo) await store.load();
  render(html`<${App} />`, document.getElementById('app'));
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

export { diffDays };
