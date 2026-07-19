/**
 * Offline unit test for the Stage 4 orchestrator's pure logic.
 *
 * Tests _validateRecommendations, _scrubNames (name guard),
 * _resolveSupportingDriftIds, _inheritPriority, _buildTargetEntities — all
 * WITHOUT MongoDB or OpenAI. Safe to run anywhere.
 *
 * Run: node scripts/test-stage4-orchestrator.js
 */

require('dotenv').config();
const assert = require('assert');
const Stage4Recommendations = require('../src/stages/stage4-recommendations');

let passed = 0;
let failed = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`✅ ${name}`);
    passed++;
  } catch (err) {
    console.log(`❌ ${name}`);
    console.log(`   ${err.message}`);
    failed++;
  }
}

const stage = new Stage4Recommendations();

console.log('🧪 Testing Stage 4 Orchestrator Logic (offline)...\n');

// ---------------------------------------------------------------------------
// _scrubNames (name guard)
// ---------------------------------------------------------------------------
console.log('1️⃣ Name guard\n');

check('replaces @mentions with a generic role', () => {
  const { text, changed } = stage._scrubNames('Ask @alice to review urgently', []);
  assert.strictEqual(changed, true);
  assert.ok(!text.includes('@alice'), text);
  assert.ok(text.includes('the appropriate person'), text);
});

check('scrubs a known team username as a whole word', () => {
  const { text, changed } = stage._scrubNames('PranjalBarnwal should merge this', ['PranjalBarnwal']);
  assert.strictEqual(changed, true);
  assert.ok(!text.includes('PranjalBarnwal'), text);
  assert.ok(text.includes('an engineer'), text);
});

check('does not scrub a substring that is not a whole word', () => {
  const { text, changed } = stage._scrubNames('The backend needs review', ['back']);
  assert.strictEqual(changed, false);
  assert.strictEqual(text, 'The backend needs review');
});

check('leaves clean generic text unchanged', () => {
  const { text, changed } = stage._scrubNames('A reviewer with frontend expertise should review', ['alice']);
  assert.strictEqual(changed, false);
  assert.strictEqual(text, 'A reviewer with frontend expertise should review');
});

check('handles empty / non-string input', () => {
  assert.strictEqual(stage._scrubNames('', []).changed, false);
  assert.strictEqual(stage._scrubNames(null, []).text, '');
});

// ---------------------------------------------------------------------------
// _validateRecommendations
// ---------------------------------------------------------------------------
console.log('\n2️⃣ Recommendation validation\n');

const validRiskIds = new Set(['risk_1', 'risk_2']);

check('keeps only citations to risks that exist', () => {
  const out = stage._validateRecommendations(
    [{ type: 'expedite_review', action: 'do it', addressesRiskIds: ['risk_1', 'ghost'], confidence: 0.8 }],
    validRiskIds, []
  );
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual(out[0].addressesRiskIds, ['risk_1']);
  assert.strictEqual(out[0].inferred, false);
});

check('flags inferred when no valid citation remains', () => {
  const out = stage._validateRecommendations(
    [{ type: 'monitor', action: 'watch', addressesRiskIds: ['ghost'], confidence: 0.5 }],
    validRiskIds, []
  );
  assert.strictEqual(out[0].inferred, true);
});

check('coerces unknown type/urgency to defaults', () => {
  const out = stage._validateRecommendations(
    [{ type: 'made_up', urgency: 'whenever', action: 'x', addressesRiskIds: ['risk_1'] }],
    validRiskIds, []
  );
  assert.strictEqual(out[0].type, 'monitor');
  assert.strictEqual(out[0].urgency, 'soon');
});

check('clamps confidence and defaults when missing', () => {
  const out = stage._validateRecommendations(
    [{ type: 'monitor', action: 'x', confidence: 9, addressesRiskIds: ['risk_1'] }],
    validRiskIds, []
  );
  assert.strictEqual(out[0].confidence, 1);
});

check('sets _nameGuardHit when action contains a team name', () => {
  const out = stage._validateRecommendations(
    [{ type: 'expedite_review', action: 'Get alice to review', addressesRiskIds: ['risk_1'] }],
    validRiskIds, ['alice']
  );
  assert.strictEqual(out[0]._nameGuardHit, true);
  assert.ok(!out[0].action.includes('alice'));
});

check('drops recommendations with neither action nor title', () => {
  const out = stage._validateRecommendations(
    [{ type: 'monitor', addressesRiskIds: ['risk_1'] }],
    validRiskIds, []
  );
  assert.strictEqual(out.length, 0);
});

// ---------------------------------------------------------------------------
// _resolveSupportingDriftIds / _inheritPriority / _buildTargetEntities
// ---------------------------------------------------------------------------
console.log('\n3️⃣ Traceability + priority inheritance\n');

const risksById = new Map([
  ['risk_1', { riskId: 'risk_1', priority: 'P1', repoFullName: 'o/be', entityType: 'issue',
    entityNumber: 999, entityTitle: 'Payments', supportingDriftIds: ['d1', 'd2'],
    state: { githubUrl: 'http://gh/999' } }],
  ['risk_2', { riskId: 'risk_2', priority: 'P2', repoFullName: 'o/fe', entityType: 'pull_request',
    entityNumber: 4, entityTitle: 'Auth', supportingDriftIds: ['d2', 'd3'], state: null }],
]);

check('resolves union of supporting drift ids across cited risks', () => {
  const ids = stage._resolveSupportingDriftIds({ addressesRiskIds: ['risk_1', 'risk_2'] }, risksById);
  assert.deepStrictEqual(ids.sort(), ['d1', 'd2', 'd3']);
});

check('inherits strongest priority among cited risks', () => {
  const p = stage._inheritPriority({ addressesRiskIds: ['risk_1', 'risk_2'] }, risksById);
  assert.strictEqual(p, 'P1');
});

check('inferred rec (no cited risk) defaults to P2', () => {
  const p = stage._inheritPriority({ addressesRiskIds: [] }, risksById);
  assert.strictEqual(p, 'P2');
});

check('builds deduped target entities from cited risks', () => {
  const ents = stage._buildTargetEntities({ addressesRiskIds: ['risk_1', 'risk_2', 'risk_1'] }, risksById);
  assert.strictEqual(ents.length, 2);
  assert.strictEqual(ents[0].number, 999);
  assert.strictEqual(ents[0].githubUrl, 'http://gh/999');
});

console.log(`\n${'='.repeat(50)}`);
console.log(`Passed: ${passed}  Failed: ${failed}`);
console.log('='.repeat(50));
process.exit(failed > 0 ? 1 : 0);
