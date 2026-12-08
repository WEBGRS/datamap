// Fingerprints of the sample texts published before saved sessions had a version (v2).
// They tell an untouched old sample, and labels a sample left behind, from a visitor's own.
// Frozen: later samples never need to be added here.
export function hash(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36) + "-" + s.length;
}
export const LEGACY_CSV = {
  "1eisq45-814": "us-gdp",
  "1hm2q61-837": "us-gdp-pc",
  "gsaljt-709": "us-growth",
  "yvuxor-926": "us-pop",
  "ln6ai2-37504": "county-pop",
  "tij83c-35631": "county-growth",
  "mhgoll-2031": "world-gdp",
  "nvhxjd-1895": "world-gdp-pc",
  "go5w75-2619": "world-pop",
  "4gfxn0-1908": "world-life",
  "1ciu6u2-814": "us-gdp",
  "17qgvwl-850": "us-gdp-pc",
  "7m1nxe-717": "us-growth",
  "1i6tvba-937": "us-pop",
  "105sk9b-37515": "county-pop",
  "2etjkc-35639": "county-growth",
  "m1qj4m-2031": "world-gdp",
  "1v63rnp-1908": "world-gdp-pc",
  "axwwiw-2630": "world-pop",
  "1yags9l-1929": "world-life"
};
export const LEGACY_TEXT = new Set(["16wj2q1-15","rqpb5b-37","1qzo4xl-44","1bxsnec-17","p28ett-41","b0vilo-30","1q2avrx-25","hzbcwz-56","xo7x0e-38","vv83j7-13","rz212u-37","1204204-48","13v69c5-13","13yr800-48","9g0m4e-80","288tk3-20","1qtxn1d-39","1rl4gbw-15","1jc0yhd-49","3870vu-57","1xb9led-17","74myre-41","16yugky-57","xgwmpe-13","123rd1v-38","5mtgd6-54","1roz7al-15","q5223-43","jiford-57","afs0ce-30","11isflk-43","1w4xvp-52","14jvn6w-35","15g5l63-36","ivox8r-45","9clneq-163","1g93jhx-50","15w0e98-27","1pg2wbe-40","xxcnn4-32","ldjy62-39"]);
export const LEGACY_UNITS = ["十亿美元","%","人","岁","$bn","people","years"];
