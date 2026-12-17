// Plus de contrôle sur mes tâches, jours à venir, nouvelle offre (données fictives).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeAll, ficheView, whenOpen } from '../js/engine.js';
import { migrate, DATA_VERSION, migrateV5Config } from '../js/migrate.js';

const TODAY = '2026-12-17'; // jeudi
const base = (extra = {}) => ({
  settings: { trackingStart: '2026-11-01', launchSeeded: true, prospection: { enabled: true } },
  clients: [], prospects: [], manualTasks: [], taskState: {}, invoiceState: {},
  launch: [{ id: 'site', label: 'Finir le site', order: 1 }, { id: 'en-ligne', label: 'Mettre le site en ligne', order: 2 }],
  recurring: [{ id: 'todo1', title: 'Créer mon profil LinkedIn', scope: 'me', freq: { type: 'todo' }, createdAt: '2026-11-01' }],
  ...extra,
});
const keys = (list) => list.map((t) => t.key);

test('Sans entreprise ni clientes : pas de Zapier, Anthropic, CFE, programme de l’année, prix', () => {
  const all = computeAll(base(), TODAY);
  const late = ficheView(all, TODAY, TODAY).late;
  for (const k of ['e:zapier:', 'e:anthropic:', 'e:cfe:', 'e:programme-annee:', 'e:prix:', 'e:obligations:', 'e:facture-electronique']) {
    assert.ok(!all.tasks.some((t) => t.key.startsWith(k)), `${k} attend`);
  }
  assert.equal(late.length, 0, 'plus rien en rose « en retard »');
  // Entreprise créée : CFE et impôts arrivent, pas encore Zapier
  const s = base({ settings: { ...base().settings, aeCreated: true } });
  const a2 = computeAll(s, TODAY);
  assert.ok(a2.tasks.some((t) => t.key === 'e:cfe:2026'));
  assert.ok(!a2.tasks.some((t) => t.key.startsWith('e:zapier:')));
  // Une vraie cliente : tout revient
  const a3 = computeAll({ ...s, clients: [{ id: 'R', name: 'Crèche R', plan: 'essentiel', startDate: '2027-01-01', createdAt: '2026-12-01' }] }, TODAY);
  assert.ok(a3.tasks.some((t) => t.key === 'e:zapier:2026-12'));
});

test('« Quand me la proposer ? » : réglable tâche par tâche, et « Passer cette fois »', () => {
  const s = base({ clients: [{ id: 'R', name: 'Crèche R', plan: 'essentiel', startDate: '2027-01-01', createdAt: '2026-12-01' }] });
  s.settings.config = { myRules: [{ id: 'zapier', when: 'jamais' }], yearlyRules: [{ id: 'programme-annee', when: '' }] };
  const all = computeAll(s, TODAY);
  assert.ok(!all.tasks.some((t) => t.key.startsWith('e:zapier:')), 'en pause');
  const prog = all.tasks.find((t) => t.key === 'e:programme-annee:2026');
  assert.deepEqual(prog.ruleRef, { list: 'yearlyRules', id: 'programme-annee' });
  assert.ok(prog.late);
  s.taskState['e:programme-annee:2026'] = { skipped: true, skippedAt: TODAY };
  const a2 = computeAll(s, TODAY);
  assert.equal(a2.tasks.find((t) => t.key === 'e:programme-annee:2026').hidden, true, 'passée cette fois');
  assert.ok(!ficheView(a2, TODAY, TODAY).late.some((t) => t.key === 'e:programme-annee:2026'));
  assert.equal(whenOpen({ clientsOnly: true }, { mode: 'lancement' }), false, 'ancien réglage « clientes seulement » respecté');
});

test('Un jour à venir montre ce qui reste en cours (lancement, tâches « une fois »)', () => {
  const all = computeAll(base(), TODAY);
  const tomorrow = ficheView(all, '2026-12-18', TODAY);
  assert.deepEqual(keys(tomorrow.ongoing), ['l:site', 'r:todo1']);
  assert.equal(ficheView(all, TODAY, TODAY).ongoing.length, 0, 'aujourd’hui : elles sont déjà dans la fiche');
  // Cochée → plus en cours les jours suivants
  const s = base(); s.launch[0].done = true; s.launch[0].doneAt = '2026-12-17T09:00:00Z';
  assert.deepEqual(keys(ficheView(computeAll(s, TODAY), '2026-12-18', TODAY).ongoing), ['l:en-ligne', 'r:todo1']);
});

test('Mise à jour v5 : les anciens prix et documents sont retirés, le reste est gardé', () => {
  assert.deepEqual(migrateV5Config({ plans: { essentiel: { price: 499 } }, addonPrice: 90, maxSwaps: 2, rules: [{ id: 'x', title: 'Ma règle' }] }), { rules: [{ id: 'x', title: 'Ma règle' }] });
  const items = { settings: { main: { dataVersion: 4, trackingStart: '2026-11-01', launchSeeded: true, config: { plans: { premium: { price: 990 } }, myRules: [{ id: 'zapier', day: 3 }] } } } };
  const w = migrate(items, TODAY);
  assert.equal(w[0].kind, 'backup');
  const st = w.find((x) => x.kind === 'settings').data;
  assert.equal(st.dataVersion, DATA_VERSION);
  assert.equal(st.config.plans, undefined);
  assert.deepEqual(st.config.myRules, [{ id: 'zapier', day: 3 }]);
  assert.equal(computeAll({ settings: st, clients: [{ id: 'A', name: 'A', plan: 'premium', startDate: '2027-01-01', createdAt: TODAY }] }, TODAY).invoices[0].amount, 649);
});
