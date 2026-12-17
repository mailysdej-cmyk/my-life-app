// Boîte de réception privée : site (contact, visio) et Zapier (envois). Données fictives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanInbox, processInbox, inboxNotification, newInboxKey } from '../js/inbox.js';
import { computeAll, ficheView } from '../js/engine.js';

const NOW = new Date('2026-12-17T10:00:00Z');
let n = 0; const uid = () => `id${++n}`;
const apply = (items, writes) => { for (const w of writes) (items[w.kind] ||= {})[w.id] = w.data; return items; };
const arrive = (items, body) => { const c = cleanInbox(body, NOW); assert.ok(c.ok, c.error); (items.inbox ||= {})[uid()] = c.data; return items; };

test('Ce qui arrive est vérifié et nettoyé', () => {
  assert.equal(cleanInbox({ type: 'contact', creche: 'X', website: 'http://spam' }).error, 'spam', 'champ piège');
  assert.ok(!cleanInbox({ type: 'pirate', creche: 'X' }).ok);
  assert.ok(!cleanInbox({ type: 'contact' }).ok, 'vide');
  assert.ok(!cleanInbox({ type: 'visio', creche: 'X' }).ok, 'visio sans date');
  const c = cleanInbox({ type: 'contact', etablissement: '  Les Petits Pas ', email: 'DIR@EXEMPLE.FR', message: 'a'.repeat(5000), telephone: '06', junk: 'x' }, NOW).data;
  assert.equal(c.creche, 'Les Petits Pas'); assert.equal(c.email, 'dir@exemple.fr'); assert.equal(c.message.length, 2000);
  assert.equal(c.junk, undefined); assert.equal(c.source, 'Site');
  assert.equal(cleanInbox({ type: 'visio', creche: 'X', start: '2027-01-12T13:30:00Z' }).data.date, '2027-01-12T14:30', 'heure de Paris');
  assert.equal(cleanInbox({ type: 'visio', creche: 'X', date: '2027-01-12 09:00' }).data.date, '2027-01-12T09:00');
  assert.equal(cleanInbox({ type: 'envoi', to: 'a@b.fr', doc: 'n’importe' }).data.doc, 'autre');
  assert.match(newInboxKey(), /^srl_[0-9a-f]{48}$/);
  assert.equal(inboxNotification({ type: 'envoi' }), null, 'pas de notification pour mes propres envois');
  assert.equal(inboxNotification({ type: 'visio', creche: 'Les Petits Pas', date: '2027-01-12T14:30' }).body, 'Les Petits Pas · 12/01 à 14 h 30');
});

test('Demande de contact : la crèche arrive dans ma prospection et « Lui répondre » sur ma fiche', () => {
  const items = arrive({}, { type: 'contact', creche: 'Micro-crèche Les Petits Pas', name: 'Julie', email: 'dir@exemple.fr', message: 'Bonjour, vos tarifs ?', recommendedBy: 'Crèche Test Soleil' });
  const w = processInbox(items, '2026-12-17', uid);
  apply(items, w);
  const [pid, p] = Object.entries(items.prospect)[0];
  assert.equal(p.name, 'Micro-crèche Les Petits Pas'); assert.equal(p.stage, 'a_contacter'); assert.equal(p.priorite, 'haute');
  assert.equal(p.howKnown, 'Recommandée par Crèche Test Soleil'); assert.match(p.notes, /vos tarifs/);
  const task = Object.values(items.manual)[0];
  assert.equal(task.title, 'Répondre à la demande de Micro-crèche Les Petits Pas'); assert.equal(task.date, '2026-12-17');
  assert.ok(Object.values(items.inbox).every((d) => d.done));
  assert.equal(processInbox(items, '2026-12-17', uid).length, 0, 'rangée une seule fois');
  // Elle réserve ensuite une visio : même crèche (même mail), étape « Visio prévue », rendez-vous sur la fiche
  arrive(items, { type: 'visio', creche: 'Les Petits Pas', email: 'dir@exemple.fr', date: '2027-01-12T14:30' });
  apply(items, processInbox(items, '2026-12-17', uid));
  assert.equal(Object.keys(items.prospect).length, 1);
  assert.equal(items.prospect[pid].stage, 'visio'); assert.equal(items.prospect[pid].visioDate, '2027-01-12T14:30');
  const state = { settings: { trackingStart: '2026-12-01', launchSeeded: true }, prospects: Object.entries(items.prospect).map(([id, d]) => ({ ...d, id })),
    manualTasks: Object.entries(items.manual).map(([id, d]) => ({ ...d, id })) };
  const all = computeAll(state, '2026-12-17');
  assert.ok(ficheView(all, '2026-12-17', '2026-12-17').items.some((t) => t.title.startsWith('Répondre à la demande')));
  const visio = ficheView(all, '2027-01-12', '2026-12-17').items.find((t) => t.kind === 'event');
  assert.equal(visio.time, '14:30');
  assert.ok(ficheView(all, '2027-01-11', '2026-12-17').items.some((t) => t.title === 'Relire mes réponses par cœur'));
});

test('Zapier : devis et contrat envoyés notés chez la crèche ou la cliente', () => {
  const items = { prospect: { p1: { name: 'Les Lucioles', stage: 'visio', directorEmail: 'lucioles@exemple.fr' } },
    client: { c1: { name: 'Crèche Les Abeilles', plan: 'confort', directorEmail: 'abeilles@exemple.fr' } } };
  arrive(items, { type: 'envoi', doc: 'devis', to: 'lucioles@exemple.fr', subject: 'Votre devis Serelys', date: '2026-12-16' });
  arrive(items, { type: 'envoi', doc: 'contrat', to: 'abeilles@exemple.fr', date: '2026-12-17' });
  arrive(items, { type: 'envoi', doc: 'devis', to: 'abeilles@exemple.fr', date: '2026-12-10' });
  apply(items, processInbox(items, '2026-12-17', uid));
  assert.equal(items.prospect.p1.stage, 'devis'); assert.equal(items.prospect.p1.journal[0].subject, 'Votre devis Serelys');
  assert.equal(items.client.c1.contractSentDate, '2026-12-17');
  assert.equal(items.client.c1.quoteSentDate, '2026-12-10');
  assert.equal(items.client.c1.journal.length, 2);
  assert.equal(items.manual, undefined, 'pas de tâche pour mes propres envois');
});

test('L’essai depuis l’appli ne crée rien', () => {
  const items = arrive({}, { type: 'contact', creche: 'Crèche Test (essai du branchement)', source: 'Test' });
  apply(items, processInbox(items, '2026-12-17', uid));
  assert.equal(items.prospect, undefined); assert.equal(items.manual, undefined);
  assert.deepEqual(Object.values(items.inbox)[0].result, ['essai']);
});
