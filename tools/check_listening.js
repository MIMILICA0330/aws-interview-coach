// 連続音声と、録音のないカードの読み上げで、同じ順番になることを確認します。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('app.js', 'utf8');
const functionSource = source.match(/  function listenSteps\(card\) \{[\s\S]*?\n  \}/)[0];
const context = { window: {}, speechSettings: { listenMode: 'en' } };
vm.createContext(context);
vm.runInContext(fs.readFileSync('audio-tracks.js', 'utf8'), context);
vm.runInContext(functionSource, context);
const expected = {
  en: ['question', 'think', 'answer'],
  ja: ['question', 'think', 'answer', 'questionJa', 'answerJa'],
  mix: ['question', 'questionJa', 'think', 'answer', 'answerJa'],
  reverse: ['questionJa', 'question', 'answerJa', 'think', 'answer']
};
const card = { question: 'Q', answer: 'A', questionJa: '質問', answerJa: '返答' };
for (const [mode, order] of Object.entries(expected)) {
  context.speechSettings.listenMode = mode;
  assert.deepEqual(Array.from(context.listenSteps(card), s => s.part), order);
  assert.deepEqual(Array.from(context.listenSteps({ question: 'Q' }), s => s.part), ['question']);
  const track = context.window.AUDIO_TRACKS[mode];
  assert.ok(track && track.cards.length > 0, `${mode}: 音声が必要です`);
  assert.ok(fs.existsSync(track.file));
  for (const segment of track.cards) {
    assert.deepEqual(Array.from(segment.parts, p => p[0]), order);
    assert.ok(segment.start < segment.end);
    for (const [, start, end] of segment.parts) {
      assert.ok(start >= segment.start && end <= segment.end && start < end);
    }
  }
  console.log(`${mode}: ${track.cards.length} 枚の再生順を確認しました`);
}
assert.equal(context.window.AUDIO_TRACKS.reverse.cards.length, context.window.AUDIO_TRACKS.mix.cards.length);
console.log('問題はありません。');
