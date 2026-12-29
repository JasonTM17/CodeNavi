import assert from 'node:assert/strict';
import test from 'node:test';
import { selectRuntimeLoad } from '../../infra/scripts/local/spring-runtime-load.mjs';

const fixtures = [
    'stdin_stdout:javascript', 'stdin_stdout:python', 'design_pattern:javascript',
    'system_design:sysdesign_sim', 'sql_query:mysql', 'sql_query:postgresql',
].map(value => {
    const [mode, runtimeId] = value.split(':');
    return { mode, runtimeId };
});
const select = (...args) => selectRuntimeLoad(fixtures, ['--runtime-load', ...args]);

test('load requires six distinct capabilities even when a fixture is duplicated', () => {
    const five = fixtures.slice(0, -1);
    for (const invalid of [five, [...five, five[0]], [...fixtures, five[0]]]) {
        assert.throws(() => selectRuntimeLoad(invalid, ['--load-only']), /six distinct/);
    }
});

test('stage isolation and scoped recovery use only the intended learners', () => {
    assert.deepEqual(select(), { ack: true, load: true, series: true, active: fixtures });
    assert.deepEqual(select('--load-only'), { ack: false, load: true, series: false, active: fixtures });
    assert.deepEqual(select('--ack-only'), { ack: true, load: false, series: false, active: [] });
    assert.deepEqual(select('--series-only', '--key=sql_query:postgresql', '--key=sql_query:mysql'),
        { ack: false, load: false, series: true, active: fixtures.slice(4) });
});

test('wave count is bounded by the audited history page and scoped to load', () => {
    assert.equal(select('--load-only', '--waves=30').waves, 30);
    for (const n of ['0', '101', '1.5', '-1', '']) {
        assert.throws(() => select('--load-only', '--waves=' + n), /waves/);
    }
    assert.throws(() => select('--series-only', '--waves=30'), /waves/);
    assert.throws(() => select('--load-only', '--waves=1', '--waves=2'), /waves/);
});

test('invalid options cannot accidentally launch the full recovery series', () => {
    const mysql = '--key=sql_query:mysql';
    for (const args of [['--load-onyl'], ['--ack-only', '--series-only'], [mysql],
        ['--series-only', '--key=mysql'], ['--series-only', mysql, mysql]]) {
        assert.throws(() => select(...args), assert.AssertionError);
    }
});
