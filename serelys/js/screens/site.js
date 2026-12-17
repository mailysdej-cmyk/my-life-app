import { html, useState } from '../../vendor/preact-htm.js';
import { Icon } from '../ui.js';
import { SUPABASE_URL } from '../config.js';
import { INBOX_TYPES, INBOX_DOCS, cleanInbox, newInboxKey } from '../inbox.js';
import { fmtShort } from '../dates.js';

// Mon site et Zapier : la boîte de réception privée. Le site et Zapier y déposent ce qui arrive
// (demande de contact, visio réservée, devis ou contrat envoyé) ; l'appli le range toute seule.
export function SiteConnection({ S, settings, act, save }) {
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const key = settings.inboxKey;
  const address = `${SUPABASE_URL}/functions/v1/notify`;
  const list = [...S.inbox].sort((a, b) => String(b.receivedAt).localeCompare(String(a.receivedAt))).slice(0, 15);
  const test = async () => {
    setBusy(true);
    const body = { action: 'inbox', key, type: 'contact', creche: 'Crèche Test (essai du branchement)', message: 'Ceci est un essai.', source: 'Test' };
    try {
      if (act.store.demo) { const c = cleanInbox(body); await act.store.put('inbox', act.uid(), c.data); }
      else await act.store.callNotify(body);
      act.say('Essai envoyé : il apparaît dans « Dernières arrivées »');
    } catch (e) { act.say(e.message); }
    setBusy(false);
  };
  const what = (d) => (d.type === 'envoi' ? `${INBOX_DOCS[d.doc] || 'Document'} envoyé` : INBOX_TYPES[d.type] || d.type);
  return html`
    <p class="small muted" style="margin:0 6px 14px">Quand une crèche remplit le formulaire de mon site ou réserve une visio, ou quand j’envoie un devis ou un contrat, l’appli le saura toute seule : la crèche arrive dans ma prospection, la tâche « Lui répondre » ou le rendez-vous sur ma fiche, et je reçois une notification. Rien n’est jamais affiché sur le site.</p>
    <div class="card">
      <h2><${Icon} name="lock" size=${20} /> Ma clé secrète</h2>
      ${key ? html`
        <div class="info">Prête. Il restera seulement à la coller dans le formulaire de mon site et dans Zapier, le moment venu.</div>
        <div class="kv"><span>Adresse</span><b class="small" style="word-break:break-all;text-align:right">${address}</b></div>
        <div class="kv"><span>Clé</span><b class="small" style="word-break:break-all;text-align:right">${show ? key : `${key.slice(0, 8)}••••••••••••`}</b></div>
        <div class="row wrap" style="margin-top:10px">
          <button class="btn small" onClick=${() => setShow(!show)}>${show ? 'Masquer' : 'Afficher'}</button>
          <button class="btn small" onClick=${() => act.copy(`Adresse : ${address}\nClé : ${key}`, 'Adresse et clé copiées')}>Copier</button>
          <button class="btn small blue" disabled=${busy} onClick=${test}>Tester</button>
        </div>
        <p class="small muted" style="margin-top:10px">Ne la colle nulle part ailleurs que dans le formulaire de ton site et dans Zapier. Avec elle, on peut seulement déposer une demande (30 par jour au plus), jamais lire tes données.</p>
        <button class="btn ghost small block" style="margin-top:6px" onClick=${() => { if (confirm('Changer de clé ? L’ancienne ne marchera plus : il faudra coller la nouvelle dans ton site et dans Zapier.')) save({ inboxKey: newInboxKey() }); }}>Changer de clé</button>`
      : html`<p style="margin-bottom:12px">Je crée une clé secrète, rangée dans ta base privée. Elle servira au site et à Zapier.</p>
        <button class="btn primary block" onClick=${() => save({ inboxKey: newInboxKey() })}>Préparer le branchement</button>`}
    </div>
    <div class="section-title"><span>Dernières arrivées</span><span>${S.inbox.length}</span></div>
    <div class="card flat">${list.length ? list.map((d) => html`<div class="kv">
        <span><b>${what(d)}</b><div class="small muted">${d.creche || d.name || d.email || ''}${d.source === 'Test' ? ' · essai' : ''}</div></span>
        <span class="small" style="text-align:right">${d.receivedAt ? fmtShort(d.receivedAt.slice(0, 10)) : ''}<div class=${`chip ${d.done ? 'sage' : ''}`}>${d.done ? (d.source === 'Test' ? 'Essai reçu' : 'Rangée') : 'En attente'}</div></span></div>`)
      : html`<div class="empty">Rien pour l’instant.</div>`}</div>
    <div class="card">
      <h2>Ce qu’il restera à faire, plus tard</h2>
      <ol class="steps">
        <li><b>Quand le formulaire de contact du site envoie vraiment les messages</b> : on lui ajoute une ligne pour qu’il envoie aussi une copie ici.</li>
        <li><b>Quand le lien de réservation de visio marche</b> : chaque visio réservée arrive sur ta fiche, avec le rappel 1 h avant.</li>
        <li><b>Avec Zapier</b> : un dossier « Serelys-envois » dans ta boîte mail ; chaque devis ou contrat que tu y ranges est noté ici.</li>
      </ol>
      <p class="small muted">Environ une demi-heure ensemble, le moment venu.</p>
    </div>`;
}
