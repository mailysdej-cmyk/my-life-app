// Boîte de réception privée : ce qui arrive du site (formulaire de contact, réservation de visio)
// et de Zapier (devis ou contrat envoyé). Rien n'est jamais affiché sur le site.
// - cleanInbox : côté serveur (fonction « notify », action « inbox »), vérifie et nettoie ce qui arrive ;
// - processInbox : côté appli, range chaque arrivée dans ma prospection, mes clientes et ma fiche du jour.
// Ce fichier est aussi copié dans la fonction Supabase au déploiement.

export const INBOX_TYPES = { contact: 'Demande de contact', visio: 'Visio réservée', envoi: 'Document envoyé' };
export const INBOX_DOCS = { devis: 'Devis', contrat: 'Contrat', forfaits: 'Forfaits détaillés', autre: 'Document' };
export const INBOX_DAILY_MAX = 30;

const str = (v, max = 300) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim().slice(0, max);
const email = (v) => { const e = str(v, 200).toLowerCase(); return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : ''; };
// Date et heure : « 2027-01-12T14:30 », « 2027-01-12 14:30 » ou une date ISO complète (convertie en heure de Paris)
function dateTime(v) {
  const s = str(v, 40);
  if (!s) return '';
  const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}))?/);
  if (m && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(s)) return m[2] ? `${m[1]}T${m[2]}` : m[1];
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return '';
  const p = new Intl.DateTimeFormat('fr-CA', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
    .formatToParts(d).reduce((o, x) => ({ ...o, [x.type]: x.value }), {});
  return `${p.year}-${p.month}-${p.day}T${p.hour === '24' ? '00' : p.hour}:${p.minute}`;
}

// Renvoie { ok: true, data } ou { ok: false, error }. body = ce qu'envoie le site ou Zapier.
export function cleanInbox(body = {}, now = new Date()) {
  if (str(body.website)) return { ok: false, error: 'spam' }; // champ piège invisible du formulaire
  const type = INBOX_TYPES[body.type] ? body.type : null;
  if (!type) return { ok: false, error: 'Type inconnu (contact, visio ou envoi).' };
  const data = {
    type,
    receivedAt: now.toISOString(),
    creche: str(body.creche || body.etablissement || body.structure, 150),
    name: str(body.name || body.nom || body.prenom, 120),
    email: email(body.email || body.to),
    phone: str(body.phone || body.telephone, 40),
    ville: str(body.ville || body.city, 80),
    message: str(body.message, 2000),
    recommendedBy: str(body.recommendedBy || body.parrain, 150),
    date: dateTime(body.date || body.start),
    doc: type === 'envoi' ? (INBOX_DOCS[body.doc] ? body.doc : 'autre') : '',
    subject: str(body.subject || body.objet, 200),
    source: str(body.source, 40) || (type === 'envoi' ? 'Zapier' : 'Site'),
  };
  for (const k of Object.keys(data)) if (data[k] === '') delete data[k];
  if (!data.creche && !data.email && !data.name) return { ok: false, error: 'Il manque le nom de l’établissement ou un mail.' };
  if (type === 'visio' && !data.date) return { ok: false, error: 'Il manque la date de la visio.' };
  return { ok: true, data };
}

// Le titre de la notification envoyée sur le téléphone à l'arrivée
export function inboxNotification(d) {
  const who = d.creche || d.name || d.email || 'un établissement';
  if (d.type === 'contact') return { title: 'Nouvelle demande de contact', body: `${who} vous a écrit depuis le site.` };
  if (d.type === 'visio') return { title: 'Visio réservée', body: `${who}${d.date ? ` · ${d.date.slice(8, 10)}/${d.date.slice(5, 7)} à ${d.date.slice(11, 16).replace(':', ' h ')}` : ''}` };
  return null; // un envoi que j'ai fait moi-même : pas de notification
}

const norm = (s = '') => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\b(micro-?creche|creche|la|le|les|l|de|du|des)\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
const sameOrg = (a, d) => (d.email && a.directorEmail && a.directorEmail.toLowerCase() === d.email)
  || (d.creche && a.name && norm(a.name) && norm(a.name) === norm(d.creche));

// items = { kind: { id: data } } (comme dans le store). Renvoie la liste des écritures à faire.
export function processInbox(items, today, uid) {
  const writes = [];
  const prospects = { ...(items.prospect || {}) };
  const clients = { ...(items.client || {}) };
  const rows = Object.entries(items.inbox || {}).filter(([, d]) => !d.done)
    .sort((a, b) => String(a[1].receivedAt).localeCompare(String(b[1].receivedAt)));
  for (const [inboxId, d] of rows) {
    const day = (d.receivedAt || '').slice(0, 10) || today;
    const label = d.creche || d.name || d.email || 'Établissement sans nom';
    const findIn = (list) => Object.entries(list).find(([, x]) => !x.deleted && sameOrg(x, d));
    const client = findIn(clients);
    let prospect = findIn(prospects);
    const result = [];
    const log = { type: d.type, doc: d.doc || null, date: (d.date || day).slice(0, 10), subject: d.subject || null, inboxId };
    if (d.source === 'Test') { // essai du branchement depuis l'appli : rien n'est créé
      writes.push({ kind: 'inbox', id: inboxId, data: { ...d, done: true, processedAt: new Date().toISOString(), result: ['essai'] } });
      continue;
    }
    const putProspect = (id, data) => { prospects[id] = data; writes.push({ kind: 'prospect', id, data }); result.push(`prospect:${id}`); };

    if (d.type === 'contact' || d.type === 'visio') {
      if (!client) {
        const [id, cur] = prospect || [uid(), { name: label, stage: 'a_contacter', priorite: 'haute', createdAt: today, stageChangedAt: day }];
        const next = { ...cur, journal: [...(cur.journal || []), log] };
        for (const [k, v] of [['directorEmail', d.email], ['telephone', d.phone], ['ville', d.ville], ['directorFirstName', d.name], ['recommendedBy', d.recommendedBy]]) if (v && !next[k]) next[k] = v;
        if (!next.howKnown) next.howKnown = d.recommendedBy ? `Recommandée par ${d.recommendedBy}` : 'Site Serelys';
        if (d.message) next.notes = [next.notes, `Message du site (${day.split('-').reverse().join('/')}) : ${d.message}`].filter(Boolean).join('\n\n');
        if (d.type === 'visio' && d.date) { next.stage = 'visio'; next.visioDate = d.date; next.stageChangedAt = day; }
        putProspect(id, next);
        prospect = [id, next];
      }
      if (d.type === 'contact') {
        const id = `inbox-${inboxId}`;
        writes.push({ kind: 'manual', id, data: { title: `Répondre à la demande de ${label}`, date: day, clientId: client?.[0] || null,
          notes: [d.message, [d.name, d.email, d.phone].filter(Boolean).join(' · ')].filter(Boolean).join('\n\n'), fromInbox: inboxId } });
        result.push(`tache:${id}`);
      }
    }
    if (d.type === 'envoi') {
      if (client) {
        const [id, cur] = client;
        const next = { ...cur, journal: [...(cur.journal || []), log] };
        if (d.doc === 'devis' && !next.quoteSentDate) next.quoteSentDate = log.date;
        if (d.doc === 'contrat' && !next.contractSentDate) next.contractSentDate = log.date;
        clients[id] = next;
        writes.push({ kind: 'client', id, data: next });
        result.push(`cliente:${id}`);
      } else {
        const [id, cur] = prospect || [uid(), { name: label, stage: 'contactee', priorite: 'moyenne', createdAt: today, firstContact: log.date, stageChangedAt: log.date, directorEmail: d.email || '' }];
        const next = { ...cur, journal: [...(cur.journal || []), log] };
        if (d.doc === 'devis' && ['a_contacter', 'contactee', 'visio'].includes(next.stage)) { next.stage = 'devis'; next.stageChangedAt = log.date; }
        putProspect(id, next);
      }
    }
    writes.push({ kind: 'inbox', id: inboxId, data: { ...d, done: true, processedAt: new Date().toISOString(), result } });
  }
  return writes;
}

// Clé secrète de la boîte de réception (créée dans l'appli, gardée dans mes réglages)
export function newInboxKey() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return `srl_${Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')}`;
}
