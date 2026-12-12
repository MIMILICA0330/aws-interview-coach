#!/usr/bin/env node
/*
 * 会話カード（content.js）のデータに間違いがないかを確かめます。
 * 使い方（リポジトリの一番上のフォルダで実行）:  node tools/check_cards.js
 *
 * 確かめること:
 *   - id が重複していない
 *   - category が CATEGORIES のどれかになっている
 *   - 必須の項目（title, partner, question, questionJa, answer, answerJa, scene, tip）が空でない
 *   - keyPhrases（赤太字にする表現）が、すべて answer の中にそのまま含まれている
 * 問題があれば内容を表示して、終了コード 1 で終わります。
 */
const path = require("path");

global.window = {};
require(path.join(__dirname, "..", "content.js"));

const cards = window.DEFAULT_CARDS || [];
const categories = window.CATEGORIES || [];
const required = ["title", "partner", "question", "questionJa", "answer", "answerJa", "scene", "tip"];
const problems = [];
const seen = new Set();

for (const card of cards) {
  if (seen.has(card.id)) problems.push(`id が重複しています: ${card.id}`);
  seen.add(card.id);
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(card.id || "")) problems.push(`id は半角小文字・数字・ハイフンにしてください: ${card.id}`);
  if (!categories.includes(card.category)) problems.push(`${card.id}: category「${card.category}」が CATEGORIES にありません`);
  for (const key of required) if (!String(card[key] || "").trim()) problems.push(`${card.id}: ${key} が空です`);
  for (const phrase of card.keyPhrases || []) {
    if (!String(card.answer || "").toLowerCase().includes(phrase.toLowerCase())) problems.push(`${card.id}: keyPhrases「${phrase}」が answer にありません`);
  }
}

categories.forEach((category, index) => {
  const count = cards.filter((card) => card.category === category).length;
  console.log(`${String(index + 1).padStart(3, "0")} ${category}: ${count} 枚`);
  if (!count) problems.push(`カテゴリ「${category}」にカードが1枚もありません`);
});
console.log(`合計: ${cards.length} 枚 / ${categories.length} カテゴリ`);

if (problems.length) {
  console.error(`\n問題が ${problems.length} 件あります:`);
  problems.forEach((problem) => console.error(`  - ${problem}`));
  process.exit(1);
}
console.log("問題はありません。");
