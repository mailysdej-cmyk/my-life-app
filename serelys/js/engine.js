// Moteur de règles Serelys (sans IA) : à partir des clientes, des réglages et de ce que
// j'ai coché, calcule toutes les tâches, factures et chiffres. Rien n'est stocké en double :
// toute modification d'une cliente recalcule tout au prochain appel.
// Utilisé tel quel par l'appli (navigateur) et par le programme des notifications (Deno).

import {
  addDays, addMonths, addMonthsYm, dateIn, day, dayOfMonth, daysInMonth, diffDays, firstOf, fmtDate,
  fmtShort, isDate, lastOf, maxD, minD, mondayOf, weekday, monthLabel, monthName, monthsBetween, timeOf, ym,
} from './dates.js';
import { mergeConfig, mergeSettings } from './catalog.js';

export const STAGES = {
  prospect: 'Prospect', setup: 'Mise en place', offert: 'Mois offert', active: 'Active', preavis: 'Préavis', ancienne: 'Ancienne',
};
export const INVOICE_STATUS = { a_envoyer: 'À envoyer', envoyee: 'Envoyée', payee: 'Payée' };
export const PROSPECT_STAGES = {
  a_contacter: 'À contacter', contactee: 'Contactée', visio: 'Visio prévue', devis: 'Devis envoyé', cliente: 'Cliente', non: 'Pas intéressée',
};
export const PRIORITIES = { haute: 'Haute', moyenne: 'Moyenne', basse: 'Basse' };

// « Les Lucioles » → « la crèche Les Lucioles » ; « Crèche Les Lucioles » → « la crèche Les Lucioles »
export function crecheName(name = '') {
  const n = String(name).trim();
  const m = n.match(/^(?:(?:la|une)\s+)?((?:micro-)?crèches?)\s+(.+)$/i);
  return m ? `la ${m[1].toLowerCase()} ${m[2]}` : `la crèche ${n}`;
}

const euro = (n) => `${(Math.round(n * 100) / 100).toLocaleString('fr-FR', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })} €`;
export { euro };

function fill(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? `{${k}}`));
}

// ---------------------------------------------------------------- Contexte

export function makeContext(state, today) {
  const config = mergeConfig(state.settings?.config);
  const settings = mergeSettings(state.settings);
  const clients = (state.clients || []).filter((c) => !c.deleted);
  const launch = launchSteps(state, config);
  // Mode « clientes actives » dès qu'une cliente réelle (pas test) n'est pas encore partie.
  const realActive = clients.filter((c) => !c.test && clientStage(c, today) !== 'ancienne');
  return {
    config, settings, today, clients, launch, realActive,
    mode: realActive.length ? 'clientes' : 'lancement',
    entrepriseCreated: !!settings.aeCreated || launch.some((x) => x.id === 'entreprise' && x.done),
    siteOnline: !!settings.siteOnline,
    instagram: !!settings.instagram,
    byId: Object.fromEntries(clients.map((c) => [c.id, c])),
    taskState: state.taskState || {},
    invoiceState: state.invoiceState || {},
    prospects: (state.prospects || []).filter((p) => !p.deleted),
    manualTasks: (state.manualTasks || []).filter((t) => !t.deleted),
    recurring: (state.recurring || []).filter((r) => !r.deleted && !r.disabled),
  };
}

// Étapes de la checklist de lancement (celles de la base, sinon celles de départ), dans l'ordre.
export function launchSteps(state, config = mergeConfig(state.settings?.config)) {
  const saved = (state.launch || []).filter((x) => !x.deleted);
  const list = saved.length || state.settings?.launchSeeded ? saved : config.launchSteps.map((x, i) => ({ ...x, order: i + 1 }));
  return [...list].sort((a, b) => (a.order ?? 99) - (b.order ?? 99));
}
export const currentLaunchStep = (steps) => steps.find((x) => !x.done) || null;

// ---------------------------------------------------------------- Dates d'une cliente

export function clientDates(c) {
  const offert = c.offert?.enabled && isDate(c.offert.start) && isDate(c.offert.end) ? c.offert : null;
  const serviceStart = offert ? day(offert.start) : (isDate(c.startDate) ? day(c.startDate) : null);
  let paidStart = null;
  if (offert) paidStart = firstOf(addMonthsYm(ym(offert.end), 1));
  else if (serviceStart) paidStart = dayOfMonth(serviceStart) === 1 ? serviceStart : firstOf(addMonthsYm(ym(serviceStart), 1));

  let end = null; let noNotice = false;
  if (c.stop && isDate(c.stop.requestDate)) {
    const req = day(c.stop.requestDate);
    // Pendant le mois offert ou à sa fin (avant la 1re facture) : sans préavis.
    noNotice = !!(offert && paidStart && req < paidStart);
    end = isDate(c.stop.endDate) ? day(c.stop.endDate) : noNotice ? req : addMonths(req, 1);
  }
  return { offert, serviceStart, paidStart, end, noNotice };
}

export function clientStage(c, today) {
  const d = clientDates(c);
  if (d.end && today > d.end) return 'ancienne';
  if (c.stop?.requestDate) return 'preavis';
  if (d.serviceStart && today >= d.serviceStart) return d.offert && today <= day(d.offert.end) ? 'offert' : 'active';
  if (c.quoteAccepted || c.contractSignedDate) return 'setup';
  return 'prospect';
}

// Échanges et ajouts de tâches : arrêtés le 2 décembre 2026 (maxSwaps / maxAddons à 0) ; les anciens sont ignorés.
const swapsOf = (c, config) => (config.maxSwaps ? c.swaps || [] : []);
const addonsOf = (c, config) => (config.maxAddons ? c.addons || [] : []);

// Prestations de la cliente à une date donnée (forfait − échanges + ajouts)
export function clientServices(c, config, date) {
  const rank = config.plans[c.plan]?.rank || 1;
  const ids = new Set(config.services.filter((s) => (config.plans[s.plan]?.rank || 1) <= rank).map((s) => s.id));
  for (const sw of swapsOf(c, config)) {
    if (sw.since && date && date < sw.since) continue;
    if (sw.remove) ids.delete(sw.remove);
    if (sw.add) ids.add(sw.add);
  }
  for (const a of addonsOf(c, config)) {
    if (a.since && date && date < a.since) continue;
    ids.add(a.service);
  }
  return config.services.filter((s) => ids.has(s.id));
}

export function clientMoteurs(c, config, date) {
  return clientServices(c, config, date).filter((s) => s.moteur && s.moteurActive !== false).map((s) => s.moteur);
}

// Une prestation ajoutée est facturée si elle vient d'un forfait supérieur, n'est plus en essai.
function chargedAddons(c, config, date) {
  const rank = config.plans[c.plan]?.rank || 1;
  return addonsOf(c, config).filter((a) => {
    const s = config.services.find((x) => x.id === a.service);
    if (!s || (config.plans[s.plan]?.rank || 1) <= rank) return false;
    if (a.since && date < a.since) return false;
    if (isDate(a.trialEnd) && date <= day(a.trialEnd)) return false;
    return true;
  });
}

export function monthlyPrice(c, config, date) {
  const base = config.plans[c.plan]?.price || 0;
  return base + chargedAddons(c, config, date).length * config.addonPrice;
}

// ---------------------------------------------------------------- Factures

function invoiceDue(inv, config) {
  return addDays(inv.sentAt ? day(inv.sentAt) : inv.date, config.paymentDays);
}

// Calcule toutes les factures jusqu'au mois « toYm » inclus.
export function computeInvoices(ctx, toYm) {
  const { config, clients, invoiceState } = ctx;
  const all = [];
  for (const c of clients) {
    const d = clientDates(c);
    if (!d.paidStart) continue;
    const fromYm = maxD(ym(d.paidStart), c.historyFrom ? ym(c.historyFrom) : null);
    const lastYm = d.end ? minD(toYm, ym(d.end)) : toYm;
    if (d.end && d.end < d.paidStart) continue;
    let first = true;
    for (const m of monthsBetween(fromYm, lastYm)) {
      const date = m === ym(d.paidStart) ? d.paidStart : firstOf(m);
      const key = `inv:${c.id}:${m}`;
      const st = invoiceState[key] || {};
      const lines = [{ label: `Forfait ${config.plans[c.plan]?.label || ''}`, amount: config.plans[c.plan]?.price || 0 }];
      for (const a of chargedAddons(c, config, date)) {
        const s = config.services.find((x) => x.id === a.service);
        lines.push({ label: `Ajout : ${s?.label || a.service}`, amount: config.addonPrice });
      }
      let prorata = null;
      if (d.end && ym(d.end) === m && d.end < lastOf(m)) {
        const served = dayOfMonth(d.end) - dayOfMonth(date) + 1;
        prorata = { served, total: daysInMonth(m) - dayOfMonth(date) + 1 };
      }
      const discounts = [];
      const isFirst = first && (!c.historyFrom || ym(c.historyFrom) <= ym(d.paidStart));
      if (isFirst && c.marraineId && config.filleuleDiscount) {
        discounts.push({ label: 'Parrainage : remise de bienvenue', amount: config.filleuleDiscount, kind: 'filleule' });
      }
      first = false;
      all.push({ key, clientId: c.id, test: !!c.test, month: m, date, lines, prorata, discounts, isFirst,
        status: st.status || 'a_envoyer', sentAt: st.sentAt || null, paidAt: st.paidAt || null, frozen: st.status && st.status !== 'a_envoyer' ? st : null });
    }
  }
  const gross = (inv) => {
    let g = inv.lines.reduce((s, l) => s + l.amount, 0);
    if (inv.prorata) g = Math.round((g * inv.prorata.served / inv.prorata.total) * 100) / 100;
    return g;
  };
  for (const inv of all) inv.gross = gross(inv);

  // Remises de parrainage : 50 € à la marraine quand la 1re facture d'une filleule est payée.
  const credits = [];
  for (const f of clients) {
    if (!f.marraineId || !ctx.byId[f.marraineId]) continue;
    const firstInv = all.find((i) => i.clientId === f.id && i.isFirst);
    if (!firstInv || firstInv.status !== 'payee' || !firstInv.paidAt) continue;
    const P = day(firstInv.paidAt);
    const m = ctx.byId[f.marraineId];
    const md = clientDates(m);
    const active = md.serviceStart && md.serviceStart <= P && (!md.end || P <= md.end);
    const upToDate = !all.some((i) => i.clientId === m.id && i.status !== 'payee' && invoiceDue(i, config) < P);
    credits.push({ marraineId: m.id, filleuleId: f.id, date: P, amount: config.parrainageCredit, granted: !!(active && upToDate),
      reason: !active ? 'contrat de la marraine pas en cours' : !upToDate ? 'factures de la marraine pas à jour' : null });
  }
  const byClient = {};
  for (const inv of all) (byClient[inv.clientId] ||= []).push(inv);
  for (const [cid, list] of Object.entries(byClient)) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const mine = credits.filter((x) => x.marraineId === cid && x.granted).sort((a, b) => a.date.localeCompare(b.date));
    let pool = 0; let ci = 0;
    for (const inv of list) {
      while (ci < mine.length && mine[ci].date < inv.date) pool += mine[ci++].amount;
      const other = inv.discounts.reduce((s, x) => s + x.amount, 0);
      if (inv.frozen && typeof inv.frozen.amount === 'number') {
        const used = inv.frozen.parrainageUsed || 0;
        pool = Math.max(0, pool - used);
        if (used) inv.discounts.push({ label: 'Remise de parrainage (marraine)', amount: used, kind: 'marraine' });
        inv.amount = inv.frozen.amount;
      } else {
        const use = Math.min(pool, Math.max(0, inv.gross - other));
        pool -= use;
        if (use) inv.discounts.push({ label: 'Remise de parrainage (marraine)', amount: use, kind: 'marraine' });
        inv.amount = Math.max(0, inv.gross - other - use);
      }
      inv.parrainageUsed = inv.discounts.filter((x) => x.kind === 'marraine').reduce((s, x) => s + x.amount, 0);
      inv.creditLeft = pool;
    }
    // Remises gagnées après la dernière facture calculée : en attente
    let pending = pool;
    while (ci < mine.length) pending += mine[ci++].amount;
    if (list.length) list[list.length - 1].creditPending = pending;
  }
  for (const inv of all) {
    inv.due = invoiceDue(inv, config);
    inv.late = inv.status !== 'payee' && ctx.today > inv.due;
    inv.daysLate = inv.late ? diffDays(inv.due, ctx.today) : 0;
  }
  all.credits = credits;
  return all;
}

// Remise de parrainage disponible pour une marraine (pas encore appliquée à une facture envoyée)
export function pendingCredit(ctx, invoices, clientId) {
  const list = invoices.filter((i) => i.clientId === clientId && i.status === 'a_envoyer');
  const granted = invoices.credits.filter((x) => x.marraineId === clientId && x.granted).reduce((s, x) => s + x.amount, 0);
  const used = invoices.filter((i) => i.clientId === clientId && i.status !== 'a_envoyer').reduce((s, i) => s + (i.parrainageUsed || 0), 0);
  return { total: Math.max(0, granted - used), next: list[0] || null };
}

// ---------------------------------------------------------------- Tâches

function makeTask(t) {
  return { stateKey: t.key, due: null, time: null, items: null, clientId: null, kind: 'task', ...t };
}

function quoteSummary(c, ctx) {
  const { config } = ctx;
  const parts = [`Forfait ${config.plans[c.plan]?.label} (${euro(config.plans[c.plan]?.price || 0)}/mois)`];
  for (const sw of swapsOf(c, config)) {
    const r = config.services.find((s) => s.id === sw.remove); const a = config.services.find((s) => s.id === sw.add);
    parts.push(`Échange : ${r?.label || '?'} → ${a?.label || '?'}`);
  }
  for (const a of addonsOf(c, config)) {
    const s = config.services.find((x) => x.id === a.service);
    parts.push(`Ajout : ${s?.label} (+${config.addonPrice} €/mois${a.trialEnd ? `, essai gratuit jusqu’au ${fmtShort(a.trialEnd)}` : ''})`);
  }
  const d = clientDates(c);
  const price = monthlyPrice({ ...c, addons: (c.addons || []).map((a) => ({ ...a, trialEnd: null, since: null })) }, config, '9999-12-31');
  parts.push(`Montant total : ${euro(price)}/mois`);
  if (d.serviceStart) parts.push(`Début : ${fmtDate(d.serviceStart)}`);
  if (d.offert) parts.push(`Mois offert : du ${fmtShort(d.offert.start)} au ${fmtShort(d.offert.end)}`);
  if (c.marraineId) parts.push(`Marraine : ${ctx.byId[c.marraineId]?.name || '?'}`);
  return parts;
}

function oneshotItems(c, ctx) {
  const { config } = ctx;
  const rank = config.plans[c.plan]?.rank || 1;
  const items = [];
  for (const [plan, list] of Object.entries(config.oneshots)) {
    if ((config.plans[plan]?.rank || 1) <= rank) list.forEach((l, i) => items.push({ id: `${plan}-${i}`, label: l }));
  }
  return items;
}

const STYLES = { classique: 'classique', doux: 'doux', perso: 'personnalisé' };
export { STYLES };

function onboardingTasks(c, ctx) {
  const { config, settings } = ctx;
  const n = crecheName(c.name);
  const out = [];
  const d = clientDates(c);
  const k = (s) => `c:${c.id}:ob:${s}`;
  const add = (t) => out.push(makeTask({ clientId: c.id, onboarding: true, ...t }));
  const disc = isDate(c.discoveryDate) ? day(c.discoveryDate) : null;
  if (disc) {
    add({ key: k('visio'), date: disc, time: timeOf(c.discoveryDate), kind: 'event', title: `Faire la visio découverte avec ${n}`, step: false });
    add({ key: k('pdf'), date: disc, title: `Envoyer les forfaits en PDF à ${n}`, step: true });
    add({ key: k('source'), date: disc, title: `Noter comment ${n} a connu Serelys`, note: ['Et le nom de sa crèche marraine, s’il y en a une.'], step: true, autoDone: !!c.howKnown });
    add({ key: k('devis'), date: addDays(disc, 1), title: `Envoyer le devis à ${n}`, step: true, note: quoteSummary(c, ctx),
      autoDone: !!(c.quoteSentDate || c.quoteAccepted),
      blocked: settings.aeCreated ? null : 'Pas de devis avant d’avoir mon SIRET : coche d’abord « Auto-entreprise créée » dans Réglages.' });
  }
  if (isDate(c.quoteAccepted)) {
    add({ key: k('planif'), date: day(c.quoteAccepted), title: `Planifier la visio de signature avec ${n}`, step: true, autoDone: isDate(c.signatureVisioDate) });
  }
  if (isDate(c.signatureVisioDate)) {
    add({ key: k('signature'), date: day(c.signatureVisioDate), time: timeOf(c.signatureVisioDate), kind: 'event', title: `Faire la visio de signature avec ${n}` });
    add({ key: k('mail'), date: day(c.signatureVisioDate), title: `Envoyer le contrat et les documents à ${n}`, note: ['Un seul mail : contrat + Annexes 1 et 2 signés par moi, fiche d’infos, note aux familles, modèles de mails.'], step: true });
  }
  if (isDate(c.contractSignedDate)) {
    const s = day(c.contractSignedDate);
    add({ key: k('registre'), date: s, title: `Ajouter ${n} à mon registre des traitements`, step: true });
    const docs = makeTask({ key: k('docs'), clientId: c.id, onboarding: true, step: true, date: s, title: `Récupérer les 4 documents de ${n}`,
      items: config.docsToReceive, warning: 'Tant qu’il en manque une, je n’allume aucun moteur.' });
    out.push(docs);
    const docsState = ctx.taskState[docs.key];
    const allDocs = docsState?.done || config.docsToReceive.every((i) => docsState?.items?.[i.id]);
    if (!allDocs) {
      add({ key: k('docs-rappel'), stateKey: k('docs'), date: addDays(s, 7), title: `Relancer ${n} pour les documents manquants`,
        items: config.docsToReceive, warning: 'Tant qu’il en manque une, je n’allume aucun moteur.', reminder: true });
    }
    const svc = new Set(clientServices(c, config, d.serviceStart || s).map((x) => x.id));
    const moteurs = clientMoteurs(c, config, d.serviceStart || s).join(', ');
    const rank = config.plans[c.plan]?.rank || 1;
    const items = config.setupItems.filter((i) => (!i.service || svc.has(i.service)) && (!i.minPlan || rank >= (config.plans[i.minPlan]?.rank || 1))).map((i) => ({ id: i.id, label: fill(i.label, { moteurs }) }));
    add({ key: k('setup'), date: addDays(s, 1), due: d.serviceStart && d.serviceStart > s ? addDays(d.serviceStart, -1) : null,
      title: `Mettre en place ${n}`, items, step: true, blocked: allDocs ? null : 'Tant qu’il manque un des 4 éléments, je n’allume aucun moteur.', softBlock: true });
  }
  if (d.paidStart && isDate(c.contractSignedDate)) {
    if (c.style === 'perso') {
      add({ key: k('apercu'), date: d.paidStart, title: `Envoyer l’aperçu de son style à ${n}`, note: ['Puis jusqu’à 2 séries d’ajustements.'], step: true });
    }
    add({ key: k('oneshots'), date: d.paidStart, title: `Livrer les documents de départ à ${n}`, note: [`Style ${STYLES[c.style] || 'classique'}.`], items: oneshotItems(c, ctx), step: true });
  }
  return out;
}

function monthlyTasks(c, ctx, fromYm, toYm) {
  const { config } = ctx;
  const d = clientDates(c);
  if (!d.serviceStart) return [];
  const out = [];
  const start = maxD(d.serviceStart, c.historyFrom ? day(c.historyFrom) : null);
  const months = monthsBetween(maxD(ym(start), fromYm), d.end ? minD(toYm, ym(d.end)) : toYm);
  const invoiceDates = new Set();
  for (const m of months) {
    const vars = { creche: crecheName(c.name), mois: monthName(m), mois1: monthName(addMonthsYm(m, 1)) };
    const ref = dateIn(m, 15);
    const svc = new Set(clientServices(c, config, ref).map((s) => s.id));
    for (const r of config.rules) {
      if (r.disabled) continue;
      if (r.service && !svc.has(r.service)) continue;
      if (r.id === 'facture') continue; // à part, liée aux factures
      if (r.months && !r.months.includes(Number(m.slice(5, 7)))) continue;
      const date = dateIn(m, r.day);
      if (date < start || (d.end && date > d.end)) continue;
      const key = `c:${c.id}:${r.id}:${m}`;
      const due = r.dueNextMonthDay ? dateIn(addMonthsYm(m, 1), r.dueNextMonthDay) : r.dueDay ? dateIn(m, r.dueDay) : null;
      const t = makeTask({ key, clientId: c.id, date, due, title: fill(r.title, vars), rule: r.id, month: m,
        note: r.note ? [fill(r.note, vars)] : null });
      if (r.id === 'moteurs') t.items = clientMoteurs(c, config, date).map((x, i) => ({ id: `m${i}`, label: x }));
      if (r.id === 'livraison') {
        const list = [...config.baseDeliverables];
        for (const s of clientServices(c, config, date)) for (const l of s.deliverables || []) list.push(l);
        t.items = list.map((l, i) => ({ id: `l${i}`, label: fill(l, vars) }));
      }
      if (r.id === 'visio-proposer') t.autoDone = !!c.visios?.[m];
      if (r.id === 'newsletter-check') {
        // Pas de vérification tant qu'aucune newsletter n'a été préparée le mois d'avant (1er mois de la cliente)
        const prep = dateIn(addMonthsYm(m, -1), config.rules.find((x) => x.id === 'newsletter-prep')?.day || 20);
        if (prep < start || !clientServices(c, config, prep).some((x) => x.id === 'newsletter')) continue;
      }
      if (r.id === 'infos-recues') {
        t.question = true;
        const st = ctx.taskState[key];
        if (st?.answer === 'non') {
          const ad = st.answeredAt ? day(st.answeredAt) : date;
          const rk = `${key}:relance`;
          out.push(makeTask({ key: rk, clientId: c.id, date: ad, title: `Relancer ${crecheName(c.name)} pour ses infos du mois`, month: m }));
          const r7 = dateIn(m, 7);
          if (!ctx.taskState[rk]?.done && r7 > ad) {
            out.push(makeTask({ key: `${key}:relance7`, stateKey: rk, clientId: c.id, date: r7, reminder: true, title: `Relancer encore ${crecheName(c.name)} pour ses infos du mois`, month: m }));
          }
        }
      }
      out.push(t);
    }
    if (svc.has('visio') && isDate(c.visios?.[m])) {
      const v = c.visios[m];
      out.push(makeTask({ key: `c:${c.id}:visio:${m}`, clientId: c.id, date: day(v), time: timeOf(v), kind: 'event', title: `Faire la visio de suivi avec ${crecheName(c.name)}`, note: ['30 minutes.'], remindBefore: 60, month: m }));
    }
    if (svc.has('reunion') && isDate(c.reunions?.[m])) {
      const r = day(c.reunions[m]);
      out.push(makeTask({ key: `c:${c.id}:cr:${m}`, clientId: c.id, date: addDays(r, 2), title: `Envoyer le compte rendu de réunion à ${crecheName(c.name)}`, month: m,
        items: [{ id: 'notes', label: 'Notes de la directrice reçues (sinon, la relancer)' }, { id: 'envoye', label: 'Brouillon du moteur relu et envoyé' }],
        note: ['Le moteur prépare le brouillon tout seul quand la directrice envoie ses notes. Si rien n’est arrivé, je la relance.'] }));
    }
  }
  return out;
}

function invoiceTasks(invoices, ctx) {
  const out = [];
  for (const inv of invoices) {
    const c = ctx.byId[inv.clientId];
    const n = crecheName(c.name);
    out.push(makeTask({ key: `c:${c.id}:facture:${inv.month}`, clientId: c.id, date: inv.date, invoiceKey: inv.key, kind: 'invoice',
      title: `Envoyer la facture à ${n} (${euro(inv.amount)})`, autoDone: inv.status !== 'a_envoyer', note: invoiceNote(inv, ctx) }));
    if (inv.status === 'envoyee') {
      out.push(makeTask({ key: `${inv.key}:rappel`, clientId: c.id, date: inv.due, invoiceKey: inv.key,
        title: `Relancer gentiment ${n} pour sa facture de ${monthName(inv.month)}`, note: [`${euro(inv.amount)}, à payer avant le ${fmtShort(inv.due)}.`] }));
      out.push(makeTask({ key: `${inv.key}:retard`, clientId: c.id, date: addDays(inv.due, ctx.config.lateDays), invoiceKey: inv.key, alert: true,
        title: `Décider si je suspends le service de ${n}`, note: [`Sa facture de ${monthName(inv.month)} a ${ctx.config.lateDays} jours de retard (contrat, article 12).`] }));
    }
  }
  return out;
}

export function invoiceNote(inv, ctx) {
  const lines = inv.lines.map((l) => `${l.label} : ${euro(l.amount)}`);
  if (inv.prorata) lines.push(`Au prorata : ${inv.prorata.served} jours sur ${inv.prorata.total}`);
  for (const x of inv.discounts) lines.push(`${x.label} : −${euro(x.amount)}`);
  lines.push(`Total : ${euro(inv.amount)} · à payer avant le ${fmtShort(addDays(inv.sentAt ? day(inv.sentAt) : inv.date, ctx.config.paymentDays))}`);
  return lines;
}

function dateLinkedTasks(c, ctx) {
  const { config } = ctx;
  const d = clientDates(c);
  const out = [];
  const n = crecheName(c.name);
  if (d.offert && (!d.end || d.end >= addDays(day(d.offert.end), -5))) {
    out.push(makeTask({ key: `c:${c.id}:offert-fin`, clientId: c.id, date: addDays(day(d.offert.end), -5), title: `Demander à ${n} si elle continue après le mois offert`, note: [`Fin du mois offert : ${fmtDate(d.offert.end)}.`] }));
  }
  for (const a of addonsOf(c, config)) {
    if (!isDate(a.trialEnd)) continue;
    const s = config.services.find((x) => x.id === a.service);
    out.push(makeTask({ key: `c:${c.id}:essai:${a.service}`, clientId: c.id, date: addDays(day(a.trialEnd), -5),
      title: `Demander à ${n} si elle garde « ${s?.label || a.service} »`, note: [`+${config.addonPrice} € par mois après l’essai.`] }));
  }
  if (d.serviceStart) {
    const p = addDays(addMonths(d.serviceStart, 2), -1);
    if (!d.end || p <= d.end) out.push(makeTask({ key: `c:${c.id}:parrainage`, clientId: c.id, date: p, title: `Présenter le parrainage à ${n}`, note: ['Lui donner la fiche parrainage.'] }));
  }
  if (d.end) {
    out.push(makeTask({ key: `c:${c.id}:cloture`, clientId: c.id, date: addDays(d.end, 1), due: addDays(d.end, 30), title: `Clôturer le dossier de ${n}`, note: [`Fin du contrat : ${fmtDate(d.end)}.`], items: config.closingItems }));
  }
  return out;
}

function myTasks(ctx, invoices, fromYm, toYm) {
  const { config, settings } = ctx;
  const out = [];
  const add = (t) => out.push(makeTask({ mine: true, ...t }));
  for (const m of monthsBetween(fromYm, toYm)) {
    for (const r of config.myRules) {
      if (r.disabled || !whenOpen(r, ctx)) continue;
      add({ key: `e:${r.id}:${m}`, date: dateIn(m, r.day), title: fill(r.title, { mois: monthName(m) }), note: r.note ? [r.note] : null, legal: !!r.legal, ruleRef: { list: 'myRules', id: r.id } });
    }
  }
  for (const r of config.weekdayRules || []) {
    if (r.disabled || !whenOpen(r, ctx)) continue;
    for (let d = firstOf(fromYm); d <= lastOf(toYm); d = addDays(d, 1)) {
      const wd = weekday(d);
      if (wd >= 1 && wd <= 5) add({ key: `e:${r.id}:${d}`, date: d, title: r.title, note: r.note ? [r.note] : null, daily: true, ruleRef: { list: 'weekdayRules', id: r.id } });
    }
  }
  const allYears = [...new Set(monthsBetween(fromYm, toYm).map((m) => m.slice(0, 4)))];
  for (const y of allYears) {
    for (const r of config.yearlyRules || []) {
      if (r.disabled || !whenOpen(r, ctx)) continue;
      add({ key: `e:${r.id}:${y}`, date: `${y}-${r.date}`, due: r.due ? `${y}-${r.due}` : null, title: r.title, note: r.note ? [r.note] : null, legal: !!r.legal, ruleRef: { list: 'yearlyRules', id: r.id } });
    }
    if (settings.rcProRenewal) add({ key: `e:rcpro-renouvellement:${y}`, date: `${y}-${settings.rcProRenewal}`, title: 'Renouveler mon assurance RC pro', note: ['C’est sa date anniversaire.'], legal: true });
  }
  // Déclaration Urssaf
  const aeStart = settings.aeCreationDate ? day(settings.aeCreationDate) : null;
  for (const p of aeStart ? urssafPeriods(settings, addMonthsYm(fromYm, -3), toYm) : []) {
    if (p.end < aeStart) continue;
    const amount = encaisse(invoices, p.start, p.end);
    add({ key: `e:urssaf:${p.id}`, date: addDays(p.deadline, -settings.urssafReminderDays), due: p.deadline, kind: 'urssaf', legal: true,
      title: `Déclarer mon chiffre d’affaires ${p.label} à l’Urssaf`, note: [`${euro(amount)} encaissés. Avant le ${fmtDate(p.deadline)}.`] });
  }
  const years = [...new Set(monthsBetween(fromYm, toYm).map((m) => m.slice(0, 4)))];
  for (const y of ctx.entrepriseCreated ? years : []) {
    add({ key: `e:obligations:${y}`, date: `${y}-${settings.obligationsDate}`, title: 'Relire mes obligations d’entrepreneuse', note: ['Les règles changent chaque année.'] });
  }
  if (settings.rcProDate) add({ key: 'e:rcpro', date: day(settings.rcProDate), title: 'Souscrire mon assurance RC pro', note: ['Avant la première signature.'] });
  if (settings.aeTaskDate) add({ key: 'e:creation-ae', date: day(settings.aeTaskDate), title: 'Créer mon auto-entreprise', note: ['Pas de devis ni de facture sans SIRET.'], autoDone: !!settings.aeCreated });
  if (aeStart && !settings.acreDone) {
    const limit = addDays(aeStart, 60);
    const left = diffDays(ctx.today, limit);
    for (const j of [7, 30, 50, 58]) {
      add({ key: `e:acre:${j}`, stateKey: 'e:acre', date: addDays(aeStart, j), due: limit, reminder: j > 7, legal: true, link: 'https://www.autoentrepreneur.urssaf.fr',
        title: 'Demander l’ACRE sur autoentrepreneur.urssaf.fr',
        note: [left >= 0 ? `Il reste ${left} jour${left > 1 ? 's' : ''} (jusqu’au ${fmtDate(limit)}). Passé 60 jours, l’ACRE est perdue.` : `Le délai de 60 jours est passé depuis le ${fmtDate(limit)}.`] });
    }
  }
  if (settings.eInvoiceDate && ctx.entrepriseCreated) add({ key: 'e:facture-electronique', date: day(settings.eInvoiceDate), title: 'Préparer la facture électronique', note: ['Obligatoire pour émettre des factures à partir du 1er septembre 2027.'], legal: true });
  return out;
}

export function urssafPeriods(settings, fromYm, toYm) {
  const out = [];
  for (const m of monthsBetween(fromYm, toYm)) {
    if (settings.urssafPeriod === 'trimestriel') {
      const mo = Number(m.slice(5, 7));
      if ((mo - 1) % 3 !== 0) continue;
      const endYm = addMonthsYm(m, 2);
      const q = (mo - 1) / 3 + 1;
      out.push({ id: `${m.slice(0, 4)}-T${q}`, label: `du ${q === 1 ? '1er' : `${q}e`} trimestre ${m.slice(0, 4)}`, start: firstOf(m), end: lastOf(endYm), deadline: lastOf(addMonthsYm(endYm, 1)) });
    } else {
      out.push({ id: m, label: `${/^[aeiou]/.test(monthName(m)) ? 'd’' : 'de '}${monthLabel(m)}`, start: firstOf(m), end: lastOf(m), deadline: lastOf(addMonthsYm(m, 1)) });
    }
  }
  return out;
}

export function encaisse(invoices, from, to) {
  return invoices.filter((i) => !i.test && i.status === 'payee' && i.paidAt && day(i.paidAt) >= from && day(i.paidAt) <= to).reduce((s, i) => s + i.amount, 0);
}

// Relance proposée quand une crèche est « Contactée » depuis 7 jours sans changement (une seule relance).
function prospectTasks(ctx) {
  const out = [];
  for (const p of ctx.prospects) {
    const since = isDate(p.stageChangedAt) ? day(p.stageChangedAt) : isDate(p.firstContact) ? day(p.firstContact) : null;
    if (p.stage === 'contactee' && since) {
      out.push(makeTask({ key: `p:${p.id}:relance:${since}`, prospectId: p.id, date: addDays(since, ctx.config.prospectFollowUpDays),
        title: `Relancer ${crecheName(p.name)} par mail`, note: [`Contactée le ${fmtDate(since)}, sans nouvelles depuis.`] }));
    }
    if (p.stage === 'visio' && isDate(p.visioDate)) {
      out.push(makeTask({ key: `p:${p.id}:visio`, prospectId: p.id, date: day(p.visioDate), time: timeOf(p.visioDate), kind: 'event', title: `Faire la visio découverte avec ${crecheName(p.name)}` }));
    }
  }
  return out;
}

// ---------------------------------------------------------------- Mes tâches récurrentes

const isoWeekday = (d) => ((weekday(d) + 6) % 7) + 1; // 1 = lundi … 7 = dimanche
export const WEEKDAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

// Dates d'une fréquence entre from et to. freq.type : daily | weekdays | monthly | interval | once.
export function recurringDates(freq = {}, from, to) {
  const out = [];
  const inRange = (d) => d >= from && d <= to;
  if (freq.type === 'daily' || freq.type === 'weekdays') {
    for (let d = from; d <= to; d = addDays(d, 1)) {
      if (freq.type === 'daily' || (freq.weekdays || []).includes(isoWeekday(d))) out.push({ date: d });
    }
  } else if (freq.type === 'monthly') {
    for (const m of monthsBetween(addMonthsYm(ym(from), -1), ym(to))) {
      if (freq.rangeFrom) {
        const date = dateIn(m, freq.rangeFrom);
        const toDay = freq.rangeTo || freq.rangeFrom;
        const due = toDay >= freq.rangeFrom ? dateIn(m, toDay) : dateIn(addMonthsYm(m, 1), toDay);
        if (due >= from && date <= to) out.push({ date, due: due !== date ? due : null });
      } else {
        for (const md of freq.monthDays || []) { const date = dateIn(m, md); if (inRange(date)) out.push({ date }); }
      }
    }
  } else if (freq.type === 'interval' && isDate(freq.start)) {
    const step = Math.max(1, Number(freq.every) || 1) * (freq.unit === 'weeks' ? 7 : 1);
    for (let d = day(freq.start); d <= to; d = addDays(d, step)) if (d >= from) out.push({ date: d });
  } else if (freq.type === 'todo') {
    out.push({ date: null });
  } else if (freq.type === 'once' && isDate(freq.date) && inRange(day(freq.date))) {
    out.push({ date: day(freq.date) });
  }
  return out;
}

export function describeFreq(freq = {}) {
  const days = (l) => l.map((x) => (x === 1 ? '1er' : x)).join(', ');
  switch (freq.type) {
    case 'daily': return 'Tous les jours';
    case 'weekdays': return (freq.weekdays || []).length ? `Le ${[...freq.weekdays].sort().map((x) => WEEKDAYS[x - 1]).join(', ')}` : 'Certains jours';
    case 'monthly': return freq.rangeFrom ? `Chaque mois, du ${days([freq.rangeFrom])} au ${days([freq.rangeTo || freq.rangeFrom])}` : `Chaque mois, le ${days(freq.monthDays || [])}`;
    case 'interval': return `Tous les ${Number(freq.every) > 1 ? `${freq.every} ` : ''}${freq.unit === 'weeks' ? 'semaines' : 'jours'}${isDate(freq.start) ? ` (à partir du ${fmtShort(freq.start)})` : ''}`;
    case 'once': return isDate(freq.date) ? `Une fois, le ${fmtDate(freq.date)}` : 'Une fois';
    case 'todo': return 'Une fois, à cocher (disparaît ensuite)';
    default: return '';
  }
}

function recurringTasks(ctx, fromYm, toYm) {
  const out = [];
  const from = firstOf(fromYm); const to = lastOf(toYm);
  for (const r of ctx.recurring) {
    if (!gateOpen(r.gate, ctx) || (r.instagram && !ctx.instagram)) continue;
    if (r.freq?.type === 'todo') {
      if (r.scope !== 'clients') out.push(makeTask({ key: `r:${r.id}`, mine: true, custom: true, todo: true, noCarry: true, hideDone: true, date: ctx.today,
        title: r.title, note: r.note ? [r.note] : null, link: r.link || null, recurringId: r.id, routine: !!r.routine, order: r.order ?? 99 }));
      continue;
    }
    // Une tâche récurrente commence le jour où je la crée : pas de « retard » sur les semaines d'avant
    const since = isDate(r.createdAt) ? maxD(from, day(r.createdAt)) : from;
    const occ = recurringDates(r.freq, since, to).filter((o) => (o.due || o.date) >= since);
    const note = r.note ? [r.note] : null;
    if (r.scope === 'clients') {
      for (const c of ctx.clients) {
        if (r.plans?.length && !r.plans.includes(c.plan)) continue;
        const d = clientDates(c);
        if (!d.serviceStart) continue;
        const n = crecheName(c.name);
        const title = r.title.includes('{creche}') ? fill(r.title, { creche: n }) : `${r.title} pour ${n}`;
        for (const o of occ) {
          if (o.date < d.serviceStart || (d.end && o.date > d.end)) continue;
          out.push(makeTask({ key: `r:${r.id}:${c.id}:${o.date}`, clientId: c.id, date: o.date, due: o.due || null, title, note, link: r.link || null, recurringId: r.id }));
        }
      }
    } else {
      if (r.clientsOnly && ctx.mode !== 'clientes') continue;
      // Routine du jour (carte « Ma routine prospection ») : ce qui n'est pas fait ne s'accumule pas en retard
      for (const o of occ) out.push(makeTask({ key: `r:${r.id}:${o.date}`, mine: true, custom: true, date: o.date, due: o.due || null, title: r.title, note,
        link: (r.link === 'prospection' ? prospectionUrl(ctx) : r.link) || null, recurringId: r.id, routine: !!r.routine, order: r.order ?? 99,
        group: r.group || null, short: r.short || null, noCarry: r.group === 'routine' }));
    }
  }
  return out;
}

// Une tâche peut attendre une étape : 'site' (site en ligne) ou 'entreprise' (entreprise créée).
export const GATES = { site: 'Quand mon site est en ligne', entreprise: 'Quand mon entreprise est créée' };
export function gateOpen(gate, ctx) {
  if (gate === 'site') return ctx.siteOnline;
  if (gate === 'entreprise') return ctx.entrepriseCreated;
  return true;
}
// Mes tâches automatiques : à partir de quand elles apparaissent (réglable tâche par tâche)
export const WHEN = { '': 'Tout de suite', entreprise: 'Quand mon entreprise est créée', clientes: 'Quand j’ai des clientes', jamais: 'Jamais (en pause)' };
export function whenOpen(r, ctx) {
  const w = r.when || (r.clientsOnly ? 'clientes' : '');
  if (w === 'jamais') return false;
  if (w === 'clientes') return ctx.mode === 'clientes';
  if (w === 'entreprise') return ctx.entrepriseCreated;
  return true;
}
const prospectionUrl = (ctx) => prospectionSettings(ctx.settings).url || ctx.settings.libraryUrl || null;

// ---------------------------------------------------------------- Prospection : X mails par semaine

export function prospectionSettings(settings) {
  return { enabled: true, goal: 25, mode: 'quotidien', blocDay: 1, ...(settings.prospection || {}) };
}

// Prévu chaque jour ouvré de la semaine (lundi = 0 … vendredi = 4)
function plannedMails(ps) {
  const goal = Math.max(0, Number(ps.goal) || 0);
  if (ps.mode === 'bloc') return [0, 1, 2, 3, 4].map((i) => (i + 1 === Number(ps.blocDay) ? goal : 0));
  return [0, 1, 2, 3, 4].map((i) => Math.floor(goal / 5) + (i < goal % 5 ? 1 : 0));
}

export function weekMails(ctx, d) {
  const mon = mondayOf(d);
  let sent = 0;
  for (let i = 0; i < 7; i++) sent += Number(ctx.taskState[`pm:${addDays(mon, i)}`]?.sent) || 0;
  const ps = prospectionSettings(ctx.settings);
  return { sent, goal: Number(ps.goal) || 0, missing: Math.max(0, (Number(ps.goal) || 0) - sent), enabled: ps.enabled && ctx.entrepriseCreated };
}

function prospectionTasks(ctx, weeks = 4) {
  const ps = prospectionSettings(ctx.settings);
  if (!ps.enabled || !ctx.entrepriseCreated) return [];
  const out = [];
  const planned = plannedMails(ps);
  for (let w = 0; w < weeks; w++) {
    const mon = addDays(mondayOf(ctx.today), 7 * w);
    let cumPlanned = 0; let sentBefore = 0;
    let sentWeek = 0;
    for (let i = 0; i < 7; i++) sentWeek += Number(ctx.taskState[`pm:${addDays(mon, i)}`]?.sent) || 0;
    for (let i = 0; i < 5; i++) {
      const d = addDays(mon, i);
      cumPlanned += planned[i];
      const sent = Number(ctx.taskState[`pm:${d}`]?.sent) || 0;
      // Aujourd'hui : ce qui était prévu jusqu'ici dans la semaine, moins ce qui est déjà envoyé (le reste est reporté)
      const target = d === ctx.today ? Math.max(0, cumPlanned - sentBefore) : planned[i];
      sentBefore += sent;
      if (target <= 0 && sent <= 0) continue;
      out.push(makeTask({ key: `pm:${d}`, kind: 'prosp', prosp: true, mine: true, noCarry: true, routine: true, group: 'routine', order: 1, date: d, target: Math.max(target, sent), sent,
        short: `Envoyer ${target} nouveau${target > 1 ? 'x' : ''} mail${target > 1 ? 's' : ''}`,
        title: `Envoyer ${target} nouveau${target > 1 ? 'x' : ''} mail${target > 1 ? 's' : ''} de prospection`, link: prospectionUrl(ctx),
        weekSent: sentWeek, weekGoal: Number(ps.goal) || 0, note: [`Cette semaine : ${sentWeek} / ${ps.goal} mails.`] }));
    }
  }
  return out;
}

// Mon lancement : seulement la prochaine étape sur la fiche du jour (et celle cochée aujourd'hui, barrée)
function launchTasks(ctx) {
  const steps = ctx.launch;
  const cur = currentLaunchStep(steps);
  const out = [];
  steps.forEach((x, i) => {
    const doneToday = x.done && x.doneAt && day(x.doneAt) === ctx.today;
    if (x !== cur && !doneToday) return;
    out.push(makeTask({ key: `l:${x.id}`, launchId: x.id, launch: true, mine: true, custom: true, noCarry: true, date: ctx.today, title: x.label,
      launchPos: i + 1, launchTotal: steps.length }));
  });
  return out;
}

// La veille d'une visio de découverte ou de signature : relire mes réponses par cœur
function visioEveTasks(tasks) {
  return tasks.filter((t) => t.kind === 'event' && (/:ob:(visio|signature)$/.test(t.key) || /^p:.*:visio$/.test(t.key))).map((e) => makeTask({
    key: `rv:${e.key}`, mine: true, custom: true, date: addDays(e.date, -1), openTab: 'cards', expires: e.date,
    title: 'Relire mes réponses par cœur', note: [`Visio demain${e.time ? ` à ${e.time.replace(':', ' h ')}` : ''} : ${e.title.replace(/^Faire la /, '')}.`] }));
}

// Toutes les tâches, avec leur état. Options : horizon en mois après aujourd'hui.
export function computeAll(state, today, { monthsAhead = 3 } = {}) {
  const ctx = makeContext(state, today);
  const toYm = addMonthsYm(ym(today), monthsAhead);
  const trackingStart = ctx.settings.trackingStart ? day(ctx.settings.trackingStart) : today;
  const fromYm = ym(trackingStart);
  const invoices = computeInvoices(ctx, toYm);
  let tasks = [];
  for (const c of ctx.clients) {
    tasks.push(...onboardingTasks(c, ctx), ...monthlyTasks(c, ctx, fromYm, toYm), ...dateLinkedTasks(c, ctx));
  }
  tasks.push(...invoiceTasks(invoices, ctx), ...myTasks(ctx, invoices, fromYm, toYm), ...prospectTasks(ctx),
    ...recurringTasks(ctx, fromYm, toYm), ...prospectionTasks(ctx), ...launchTasks(ctx));
  tasks.push(...visioEveTasks(tasks));
  for (const m of ctx.manualTasks) {
    if (!isDate(m.date)) continue;
    tasks.push(makeTask({ key: `m:${m.id}`, manualId: m.id, clientId: m.clientId || null, date: day(m.date), time: timeOf(m.date), title: m.title, manual: true, notes: m.notes }));
  }
  const horizon = lastOf(toYm);
  tasks = tasks.filter((t) => (t.due || t.date) >= trackingStart && t.date <= horizon);
  planFiches(tasks, ctx);
  for (const t of tasks) {
    const st = ctx.taskState[t.stateKey] || {};
    t.state = st;
    const itemsDone = t.items?.length ? t.items.every((i) => st.items?.[i.id]) : false;
    t.itemsDone = t.items ? t.items.filter((i) => st.items?.[i.id]).length : 0;
    t.done = !!(st.done || t.autoDone || (t.question && st.answer) || (t.items?.length && itemsDone));
    t.doneAt = st.doneAt || null;
    // « Demain » : la tâche est reportée, sans passer en retard
    if (t.prosp) t.done = t.target > 0 && t.sent >= t.target;
    if (t.launchId) { const x = ctx.launch.find((y) => y.id === t.launchId); t.done = !!x?.done; t.doneAt = x?.doneAt || null; }
    if (!t.done && isDate(st.snoozedUntil) && day(st.snoozedUntil) > t.plan) {
      t.snoozedUntil = day(st.snoozedUntil);
      t.plannedDate = t.plan;
      t.date = t.snoozedUntil;
      t.plan = t.snoozedUntil;
      if (t.due && t.due < t.date) t.due = t.date;
    }
    t.end = t.due || t.date;
    t.legalSoon = !!(t.legal && !t.done && t.date <= today && diffDays(today, t.end) <= ctx.config.legalNoticeDays);
    // Pas cochée le jour prévu → sur la fiche du lendemain, « en retard »
    t.late = !t.done && !t.noCarry && t.plan < today;
    if (t.noCarry && !t.done && t.plan < today) t.hidden = true;
    if (t.hideDone && t.done && (!t.doneAt || day(t.doneAt) < today)) t.hidden = true;
    if (st.skipped && !t.done) t.hidden = true; // « Passer cette fois »
    if (t.expires && !t.done && today > t.expires) t.hidden = true; // ex. relire mes réponses : inutile après la visio
    if (t.daily && !t.done && t.date < today) t.hidden = true;
    t.today = !t.done && t.plan === today;
    t.ongoing = false;
    if (t.clientId) t.client = ctx.byId[t.clientId];
  }
  // Les tâches qui partagent un même état (une tâche et ses rappels) : une seule est affichée,
  // la plus récente déjà arrivée (sinon la première à venir). Les autres sont masquées.
  const groups = new Map();
  for (const t of tasks) (groups.get(t.stateKey) || groups.set(t.stateKey, []).get(t.stateKey)).push(t);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const past = group.filter((t) => t.date <= today).sort((a, b) => b.date.localeCompare(a.date));
    const keep = past[0] || [...group].sort((a, b) => a.date.localeCompare(b.date))[0];
    for (const t of group) if (t !== keep) t.hidden = true;
  }
  // Une tâche qui revient (chaque semaine, chaque mois…) et que j'ai laissée passer : seule la plus
  // récente reste. Les fois d'avant ne s'empilent pas en retard.
  const series = new Map();
  for (const t of tasks) {
    const id = t.clientId ? null : t.recurringId && !t.todo && !t.noCarry ? `r:${t.recurringId}` : t.ruleRef && !t.daily ? `e:${t.ruleRef.id}` : null;
    if (id && t.plan <= today) (series.get(id) || series.set(id, []).get(id)).push(t);
  }
  for (const list of series.values()) {
    const latest = list.reduce((a, b) => (b.plan > a.plan ? b : a));
    for (const t of list) if (t !== latest && !t.done) { t.hidden = true; t.superseded = true; }
  }
  tasks.sort((a, b) => (a.date + (a.time || '99')).localeCompare(b.date + (b.time || '99')));
  return { ctx, tasks, invoices, mode: ctx.mode, launch: ctx.launch };
}

function planFiches(tasks, ctx) {
  const notice = ctx.config.legalNoticeDays;
  const spread = [];
  const load = {};
  for (const t of tasks) {
    const isRange = t.due && t.due > t.date;
    if (isRange && t.clientId && t.stateKey === t.key && !t.question) { spread.push(t); continue; }
    t.plan = isRange && t.legal && t.stateKey === t.key ? maxD(t.date, addDays(t.due, -notice)) : t.date;
    if (!t.daily) load[t.plan] = (load[t.plan] || 0) + 1;
  }
  spread.sort((a, b) => a.due.localeCompare(b.due) || a.date.localeCompare(b.date) || (ctx.byId[a.clientId]?.name || '').localeCompare(ctx.byId[b.clientId]?.name || '') || a.key.localeCompare(b.key));
  for (const t of spread) {
    const days = [];
    for (let d = t.date; d <= t.due; d = addDays(d, 1)) days.push(d);
    const work = days.filter((d) => isoWeekday(d) <= 5);
    const pool = work.length ? work : days;
    let best = pool[0];
    for (const d of pool) if ((load[d] || 0) < (load[best] || 0)) best = d;
    t.plan = best;
    load[best] = (load[best] || 0) + 1;
  }
}

// ---------------------------------------------------------------- Vues

// La fiche d'un jour : tout ce qui est prévu ce jour-là (+ le retard, si c'est aujourd'hui), dans l'ordre.
export function ficheView(all, d, today) {
  const vis = all.tasks.filter((t) => !t.hidden);
  const late = d === today ? vis.filter((t) => t.late) : [];
  // Aujourd'hui : aussi ce que j'ai rattrapé (prévu un jour d'avant, coché aujourd'hui)
  const planned = vis.filter((t) => (t.plan === d && !(d === today && t.late))
    || (d === today && t.done && t.plan < d && t.doneAt && day(t.doneAt) === today));
  const rank = (t) => (t.time ? 1 : t.routine ? 4 : t.due && t.due === d ? 2 : 3);
  const pad2 = (n) => String(n ?? 99).padStart(2, '0');
  const sortKey = (t) => `${t.done ? 1 : 0}${rank(t)}${t.time || ''}${t.routine ? `${t.todo ? 1 : 0}${pad2(t.order)}` : ''}${t.client?.name || 'zz'}${t.title}`;
  const items = [...planned].sort((a, b) => sortKey(a).localeCompare(sortKey(b)));
  // En retard : d'abord les échéances légales encore tenables, puis du plus ancien au plus récent
  const urgent = (t) => (t.legal && t.due && t.due >= today ? 0 : 1);
  late.sort((a, b) => urgent(a) - urgent(b) || a.plan.localeCompare(b.plan));
  const all2 = [...late, ...items];
  // Un jour à venir : ce qui reste en cours tant que je ne l'ai pas coché (étape du lancement,
  // tâches « une fois », tâches reportées ou en retard), pour voir ce qui m'attend vraiment.
  const ongoing = d > today ? vis.filter((t) => !t.done && !planned.includes(t)
    && (t.launch || t.todo || (t.late && !t.daily) || (t.plan === today && !t.noCarry && !t.daily && !t.time && t.kind !== 'event')))
    .sort((a, b) => (a.launch ? 0 : a.todo ? 2 : 1) - (b.launch ? 0 : b.todo ? 2 : 1) || (a.order ?? 99) - (b.order ?? 99) || a.plan.localeCompare(b.plan)) : [];
  return { late, items, ongoing, total: all2.length, done: all2.filter((t) => t.done).length, remaining: all2.filter((t) => !t.done) };
}

export function todayView(all, today) {
  const sunday = addDays(mondayOf(today), 6);
  const weekEnd = sunday > today ? sunday : addDays(today, 7);
  const open = all.tasks.filter((t) => !t.done && !t.hidden);
  return {
    late: open.filter((t) => t.late),
    today: open.filter((t) => !t.late && t.plan === today),
    ongoing: [],
    week: open.filter((t) => t.plan > today && t.plan <= weekEnd && !t.daily),
    doneToday: all.tasks.filter((t) => t.done && t.doneAt && day(t.doneAt) === today),
  };
}

export function monthCycle(today) {
  const j = dayOfMonth(today);
  const last = daysInMonth(ym(today));
  const lv = Math.min(29, last);
  const phase = j < 5 ? 'infos' : j < lv ? 'prepare' : 'livre';
  return { day: j, last, phase,
    phases: [
      { id: 'infos', label: 'Infos des crèches', range: '1 → 5' },
      { id: 'prepare', label: 'Je prépare', range: `5 → ${lv}` },
      { id: 'livre', label: 'Je livre', range: `${lv} → 1er` },
    ] };
}

export function onboardingProgress(all, clientId) {
  const steps = all.tasks.filter((t) => t.clientId === clientId && t.onboarding && t.step);
  const parts = steps.map((t) => (t.done ? 1 : t.items?.length ? t.itemsDone / t.items.length : 0));
  const expected = 9; // étapes 1 à 8 (avec la livraison des documents uniques)
  const total = Math.max(expected, steps.length);
  return { done: parts.reduce((s, x) => s + x, 0), total, ratio: parts.reduce((s, x) => s + x, 0) / total };
}

export function moneySummary(all, today) {
  const { ctx, invoices } = all;
  const s = ctx.settings;
  const m = ym(today);
  const y = today.slice(0, 4);
  const monthRev = encaisse(invoices, firstOf(m), lastOf(m));
  const yearRev = encaisse(invoices, `${y}-01-01`, `${y}-12-31`);
  const real = ctx.clients.filter((c) => !c.test);
  const regular = real.filter((c) => invoices.some((i) => i.clientId === c.id && i.status === 'payee' && i.amount > 0));
  const inTrial = real.filter((c) => !regular.includes(c) && clientStage(c, today) === 'offert');
  const goal = regular.length < s.goalClients ? s.goalClients : s.goalClients2;
  const nextUrssaf = all.tasks.filter((t) => t.kind === 'urssaf' && !t.done).sort((a, b) => a.due.localeCompare(b.due))[0] || null;
  return {
    monthRev, yearRev,
    urssafEstimateMonth: Math.round(monthRev * s.urssafRate) / 100,
    urssafEstimateYear: Math.round(yearRev * s.urssafRate) / 100,
    tvaRatio: yearRev / s.tvaThreshold,
    tvaAlert: yearRev >= s.tvaThreshold * s.tvaAlertRatio,
    regularCount: regular.length, trialCount: inTrial.length, goal,
    goalLabel: goal === s.goalClients ? 'Compléter le chômage' : 'Remplacer mon salaire',
    monthInvoices: invoices.filter((i) => i.month === m || (i.status !== 'payee' && i.month < m)),
    nextUrssaf,
  };
}

// ---------------------------------------------------------------- Notifications

// Ce qui peut être notifié. En mode lancement (aucune cliente réelle) : seulement les clientes
// test, mes tâches ajoutées à la main, et les échéances légales ou paiements une fois
// l'entreprise créée. L'étape en cours de la checklist est ajoutée au résumé du matin.
export function notifiable(t, ctx) {
  if (t.done || t.hidden) return false;
  if (ctx.mode === 'clientes' || t.prosp || t.custom) return true;
  if (t.client) return !!t.client.test;
  if (t.manual) return true;
  if (t.mine) return !!t.legal && ctx.entrepriseCreated;
  return false;
}

const plural = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
const bullets = (tasks, max = 4) => tasks.slice(0, max).map((t) => `• ${t.title}`).concat(tasks.length > max ? [`• et ${tasks.length - max} autre${tasks.length - max > 1 ? 's' : ''}`] : []);

// Notifications « essentielles » (réglage par défaut) : seulement ce qui compte vraiment.
// L'étape en cours de mon lancement, mes rendez-vous, mes tâches ajoutées à la main,
// les échéances légales proches et, avec des clientes, leurs tâches du jour.
export function essential(t, ctx, today) {
  if (t.done || t.hidden) return false;
  if (t.time || t.kind === 'event') return t.plan === today; // un rendez-vous passé n'est plus à notifier
  if (t.launch || t.manual) return true;
  if (t.key.startsWith('rv:')) return true; // la veille d'une visio : relire mes réponses par cœur
  if (t.legal && t.legalSoon && (!t.mine || ctx.entrepriseCreated)) return true;
  if (t.client && (ctx.mode === 'clientes' || t.client.test)) return t.plan === today || (t.due && t.due <= today);
  return false;
}

// Une seule notification par créneau. kind : 'summary' (8 h : ma fiche du jour, + la semaine le lundi)
// ou 'reminder' (10 h / 12 h : ce qu'il reste à cocher ; le vendredi à 12 h, les mails de prospection
// qui manquent pour la semaine si weekCheck). Renvoie null s'il n'y a rien à dire.
// Réglage « essentiel » (par défaut) : moins de notifications, voir essential().
export function buildNotification(state, today, kind, { weekly = false, weekCheck = false } = {}) {
  const all = computeAll(state, today, { monthsAhead: 2 });
  const { ctx } = all;
  const fiche = ficheView(all, today, today);
  const soft = isoWeekday(today) >= 6;
  const lines = [];
  if ((ctx.settings.notifLevel || 'essentiel') !== 'complet') {
    const list = [...fiche.late, ...fiche.items].filter((t) => essential(t, ctx, today));
    const step = list.find((t) => t.launch);
    const others = list.filter((t) => !t.launch && !(t.time && kind === 'reminder')); // les rendez-vous ont leur rappel 1 h avant
    if (kind === 'summary') {
      if (step && !soft) lines.push(`Mon lancement : ${step.title} (étape ${step.launchPos}/${step.launchTotal})`);
      const keep = soft ? others.filter((t) => t.time || t.legal) : others;
      if (keep.length) lines.push(`Aujourd’hui : ${plural(keep.length, 'chose')} à ne pas oublier`, ...bullets(keep));
      if (!lines.length) return null;
      return { title: `Serelys · ${fmtDate(today)}`, body: lines.join('\n'), tag: `summary-${today}`, count: keep.length + (step && !soft ? 1 : 0) };
    }
    if (kind === 'reminder') {
      if (soft) return null;
      // Les rappels ne parlent que des échéances et des tâches des clientes (pas de l'étape du lancement)
      const rest = others.filter((t) => !t.manual || t.plan <= today);
      if (!rest.length) return null;
      return { title: 'Serelys · petit rappel', body: [`Il reste ${plural(rest.length, 'chose')} à faire :`, ...bullets(rest, 4)].join('\n'), tag: `reminder-${today}`, count: rest.length };
    }
    return null;
  }
  const late = fiche.late.filter((t) => !t.done && notifiable(t, ctx));
  const todays = fiche.items.filter((t) => !t.done && notifiable(t, ctx));
  if (kind === 'summary') {
    if (soft) late.length = 0; // jour souple : rien d'obligatoire, pas de rappel du retard
    const n = todays.length + late.length;
    if (n) lines.push(`Ma fiche du jour : ${plural(n, 'tâche')}${late.length ? `, dont ${late.length} en retard` : ''}`, ...bullets([...late, ...todays]));
    if (weekly) {
      const end = addDays(today, 6);
      const week = all.tasks.filter((t) => notifiable(t, ctx) && !t.daily && !t.prosp && t.plan > today && t.plan <= end);
      if (week.length) {
        const visios = week.filter((t) => t.kind === 'event').length;
        const invoices = week.filter((t) => t.kind === 'invoice').length;
        lines.push(`Cette semaine : ${plural(week.length, 'tâche')}${visios ? `, dont ${plural(visios, 'visio')}` : ''}${invoices ? `${visios ? ' et' : ', dont'} ${plural(invoices, 'facture')} à envoyer` : ''}`);
      }
    }
    if (!lines.length) return null;
    return { title: `Serelys · ${fmtDate(today)}`, body: lines.join('\n'), tag: `summary-${today}`, count: n };
  }
  if (kind === 'reminder') {
    if (soft) return null; // jour souple
    const rest = [...late, ...todays];
    if (rest.length) lines.push(`Il reste ${plural(rest.length, 'chose')} à cocher :`, ...bullets(rest, 4));
    if (weekCheck) {
      const w = weekMails(ctx, today);
      if (w.enabled && w.missing > 0) lines.push(`Prospection : il manque ${plural(w.missing, 'mail')} pour arriver à ${w.goal} cette semaine.`);
    }
    if (!lines.length) return null;
    return { title: 'Serelys · petit rappel', body: lines.join('\n'), tag: `reminder-${today}`, count: rest.length };
  }
  return null;
}

// Rappels « 1 h avant » des visios : renvoie celles qui commencent dans [from, to[ (heures 'HH:MM')
export function upcomingEvents(state, today, fromTime, toTime) {
  const all = computeAll(state, today, { monthsAhead: 1 });
  return all.tasks.filter((t) => t.kind === 'event' && !t.done && !t.hidden && t.date === today && t.time && t.time >= fromTime && t.time < toTime);
}
