// The full-screen test (Vision Assessment) laid out step by step for staff:
// the order, what each screen shows, what the voice says, and how each test
// decides. Read-only. Built from the same scoring code (screen-check.mjs) and
// wording file (site/data/screen-check.json) the live test uses, so it can't
// drift from them; the example size runs are played through the real rules.
//
// Screen titles are copied from site/screen-check/check.js; a test checks
// that each one still appears there.
import * as check from "./screen-check.mjs";

export const WORDING_FILE = "site/data/screen-check.json";
export const RULES_FILE = "server/lib/screen-check.mjs";
export const SCREENS_FILE = "site/screen-check/check.js";

// Each stage: who gets it, the screen title(s), the buttons, the voice lines
// (keys under "say" in the wording file), and how it decides.
const STAGES = [
  { id: "welcome", part: "before", name: "Welcome", screens: ["Vision Assessment"],
    buttons: ["I use a screen reader", "Start", "I have a code from before", "Answer questions instead"],
    lines: [["assessIntro", "Spoken welcome (Vision Assessment)"], ["intro", "Spoken welcome (old /screen-check/ link)"], ["screenReader", "After \"I use a screen reader\""]],
    how: ["The voice starts on its own after a short wait. Saying ready, start, yes, begin or go starts the test.", "\"I use a screen reader\" (also in the Menu at any time, or by saying \"I use VoiceOver\") turns the voice and microphone off and skips the display choice, the practice, the speaking speed, the pointer and the word highlighting.", "\"I have a code from before\" opens a box for the three-part code (like maple 472 river) from an earlier test, so staff can see the retake."] },
  { id: "display", part: "before", name: "Display choice", screens: ["What is easier for you to see?"], who: "Everyone except screen reader users",
    buttons: ["Regular text, Big text, Very big text", "White background, Dark background, High contrast", "Go on"],
    lines: [["displayAsk", "Asks"], ["displayDone", "After each change"], ["displayWhich", "When it isn't clear what they want"], ["displayStart", "When they ask on the welcome screen"]],
    how: ["The page changes right away. The person can ask for more than one thing at once (\"I use high contrast and big text\"), and keep changing it until it looks right.", "The tests start from it: the colors they picked are compared first, and the text never ends up smaller than the size they asked for.", "Staff see what was asked for at the start on the request."] },
  { id: "practice", part: "before", name: "Practice", screens: ["A quick practice"], who: "Everyone except screen reader users",
    buttons: ["Two boxes: left and right (top and bottom on a phone)"],
    lines: [["practice", "Computer or tablet"], ["practicePhone", "Phone"], ["practiceHeard", "After any answer"]],
    how: ["Nothing is scored. Any answer (left, right, top, bottom, ready, an arrow key or a tap) moves on."] },
  { id: "device", part: "before", name: "Device", screens: ["Your device", "Which are you using?"],
    buttons: ["Yes", "No", "then: A phone, A tablet, A computer"],
    lines: [["deviceAsk", "Asks to confirm ({device} is filled in, for example \"a Windows computer\")"], ["deviceFix", "After \"No\""]],
    how: ["The page guesses the device. If the person says no, they pick phone, tablet or computer. Phones and tablets skip the pointer test."] },
  { id: "goal", part: "before", name: "Goal", screens: ["What would you like to do on this device?"],
    buttons: ["Next", "Skip"], lines: [["goal", "Asks"]],
    how: ["Free text, typed or spoken. Saying skip moves on. Staff see it on the request."] },
];

// The tests, in the order plan() gives them.
const TESTS = {
  speech_rate: { screens: ["How fast should I talk?"], buttons: ["Keep this speed", "Faster", "Slower"],
    lines: [["rateIntro", "First time"], ["rateNow", "After each change"], ["rateKept", "When kept"]] },
  magnification: { screens: ["Read this out loud"], buttons: ["A box to type the phrase", "Done", "I can't tell", "I can't read print"],
    lines: [["readIntro", "First phrase"], ["readNext", "Each phrase after"], ["readStuck", "After two misses with nothing read"], ["noPrint", "After \"I can't read print\""], ["magDone", "When finished"]] },
  pictures: { screens: ["What picture do you see?"], buttons: ["House (1)", "Apple (2)", "Circle (3)", "Square (4)"],
    lines: [["picIntro", "First picture"], ["picNext", "Each picture after"], ["picDone", "When finished"]] },
  contrast: { screens: ["Which is easier to read?"], buttons: ["Left box", "Right box", "About the same", "I can't tell"],
    lines: [["contrastIntro", "First pair"], ["contrastNext", "Second pair"], ["contrastDone", "When finished"]] },
  cursor: { screens: ["Which is the smallest pointer you can see well?", "Which pointer color is easiest to see?"], buttons: ["Four numbered parts of the screen", "I can't tell"],
    lines: [["cursorSizeIntro", "Sizes"], ["cursorColorIntro", "Colors"], ["cursorDone", "When finished"]] },
  bold: { screens: ["Which is easier to read?"], buttons: ["Left box", "Right box", "About the same", "I can't tell"],
    lines: [["boldIntro", "Asks"], ["boldDone", "When finished"]] },
  highlight: { screens: ["Which is easier to follow?"], buttons: ["Left box", "Right box", "About the same"],
    lines: [["highlightPlain", "Reads the sentence plain"], ["highlightLit", "Reads it again, lighting each word"], ["highlightAsk", "Asks"], ["highlightSample", "The sentence it reads"]] },
};

const AFTER = [
  { id: "review", part: "after", name: "Your new settings", screens: ["Your new settings"], buttons: ["Keep these"],
    lines: [["review", "Asks"]], how: ["Shows every result. The settings are already on the page. Saying keep, yes, done or okay moves on."] },
  { id: "contact", part: "after", name: "Contact", screens: ["Would you like Lions Services to contact you?", "How should we contact you?"],
    buttons: ["Yes, please", "No, thanks", "then a form: name, phone or email, age range"],
    lines: [["contactAsk", "Asks"]], how: ["Yes opens the contact form. Only staff see what is typed. No goes straight to the results."] },
  { id: "results", part: "after", name: "Results", screens: ["Your screen settings", "Your results so far"],
    buttons: ["Print", "Copy", "How to set this up on my device", "Suggested services"],
    lines: [["finished", "Says"], ["readerIntro", "Reading the results aloud"], ["readerDone", "End of the page"], ["offerAssistant", "Offers the Resource Assistant (when it came from neither tool)"], ["guideIntro", "Reading device setup steps"]],
    how: ["Shows the code for next time, each setting in plain words, setup steps for the person's own device, and suggested services. \"Your results so far\" is the title when the person ended early."] },
];

const PLAIN = { high: "High contrast (yellow and white on black)", dark: "Light text on black", standard: "Dark text on white", regular: "Regular text", bold: "Bold text", off: "Plain text", on: "Each word lit up" };

// Plays a size test through the real rules. canRead(px) says whether this
// imaginary person gets the phrase or picture right at that size.
function sizeRun(setting, canRead, ctx) {
  const trials = [];
  for (let i = 0; i < check.MAX_TRIALS; i++) {
    const r = check.next(setting, trials, ctx);
    if (r.done) return { shown: trials.map((t) => ({ px: t.px, right: !t.cant_tell })), result: check.describe(setting, r.result) };
    const p = r.prompt;
    const ok = canRead(p.px);
    trials.push(setting === "pictures"
      ? { picture: p.picture, px: p.px, answer: ok ? p.picture : "", cant_tell: !ok }
      : { word: p.word, px: p.px, answer: ok ? p.word : "", cant_tell: !ok });
  }
  return { shown: trials.map((t) => ({ px: t.px, right: !t.cant_tell })), result: "Stopped at the trial limit" };
}

function testRules(setting, ctx) {
  const start = check.RATES.indexOf("1");
  switch (setting) {
    case "speech_rate":
      return { how: [`Starts at normal speed (${check.RATES[start]}x). Faster or slower moves one step; keep ends the test.`, `Speeds: ${check.RATES.map((r) => r + "x").join(", ")}.`, "Sets the voice speed for the rest of the test."] };
    case "magnification": {
      const sizes = check.LADDER_UP;
      return {
        how: [
          `Starts big, at ${check.START_PX}px. Each right answer skips two sizes smaller.`,
          "A miss gets one more try at the same size. Missed twice means that size is too small, and the test goes back up one size.",
          "Two right in a row at the size just above a too-small size ends the test. That is the smallest size the person can read.",
          "Missed twice at the first size, with nothing read yet, goes straight to the largest size, so someone who can't read any of it has four misses, not ten.",
          "\"I can't read print\" ends the reading test and goes to the pictures. The bold and word highlighting tests are skipped too, and the request is marked for staff.",
          "\"I can't tell\" counts as a miss. Saying most of the phrase's main words counts as right.",
          `Recommended text size is about twice the smallest size read, rounded to the page's sizes (${check.TEXT_SIZES.join("%, ")}%). Above the largest, staff are told a magnifier or zoom is needed.`,
        ],
        sizes, start: check.START_PX, unit: "px",
        examples: [
          { label: "Reads everything", ...sizeRun("magnification", () => true, ctx) },
          { label: "Can read 34px and bigger", ...sizeRun("magnification", (px) => px >= 34, ctx) },
          { label: "Can't read even the biggest", ...sizeRun("magnification", () => false, ctx) },
        ],
      };
    }
    case "pictures": {
      const sizes = check.PICTURE_LADDER_UP;
      return {
        how: [
          `The same rules as reading, with four pictures (${check.PICTURES.join(", ")}), the set eye clinics use for people who can't read letters. Starts at ${check.PICTURE_START_PX}px.`,
          "Naming two different pictures counts as a guess, not an answer. Other words count too (home for house, ball for circle, box for square).",
          "Changes nothing on the page. Tells staff how big icons and pictures need to be (about twice the smallest one named).",
        ],
        sizes, start: check.PICTURE_START_PX, unit: "px",
        examples: [
          { label: "Names everything", ...sizeRun("pictures", () => true, ctx) },
          { label: "Can see 36px and bigger", ...sizeRun("pictures", (px) => px >= 36, ctx) },
        ],
      };
    }
    case "contrast":
      return { how: [`Two pairs. First ${PLAIN[check.THEMES[0]]} against ${PLAIN[check.THEMES[1]]}; the one picked then goes against ${PLAIN[check.THEMES[2]]}.`, "\"About the same\" or \"I can't tell\" keeps the one on the left.", "The page switches to the winning colors right away."], pairs: [[check.THEMES[0], check.THEMES[1]], ["winner", check.THEMES[2]]].map((p) => p.map((x) => PLAIN[x] || "The one picked")) };
    case "cursor":
      return { how: ["Computers only. Phones, tablets and screen reader users skip it.", "First four boxes: the normal pointer, then 64, 96 and 128px. Moving the mouse over a box changes the real pointer to that size.", `Then the chosen size in four colors: ${check.CURSOR_COLORS.join(", ")}. Picking the normal pointer skips the colors (it can't be recolored).`, "\"I can't tell\" on the sizes ends the test with no change and tells staff."] };
    case "bold":
      return { how: ["One pair: regular text on the left, bold on the right.", "\"About the same\" keeps regular."], pairs: [[PLAIN.regular, PLAIN.bold]] };
    case "highlight":
      return { how: ["Skipped for screen reader users.", "The voice reads one sentence twice: plain on the left, then with each word lit up as it's spoken on the right.", "\"About the same\" keeps plain."], pairs: [[PLAIN.off, PLAIN.on]] };
    default:
      return { how: [] };
  }
}

const lineOf = (say, [key, when]) => ({ key, when, text: say && typeof say[key] === "string" ? say[key] : null });

// content: the parsed wording file.
export function testFlow(content = {}) {
  const say = content.say || {};
  const ctx = { words: content.words, phrases: content.phrases, soundsLike: content.sounds_like, seed: "admin-preview" };
  const computer = check.plan({});
  const touch = check.plan({ touchOnly: true });
  const reader = check.plan({ skipPointer: true });
  const testStages = computer.map((s) => ({
    id: s, part: "test", name: check.prettySetting(s) || s,
    who: !touch.includes(s) ? "Computers only (not phones, tablets or screen reader users)" : !reader.includes(s) ? "Everyone except screen reader users" : "Everyone",
    screens: TESTS[s].screens, buttons: TESTS[s].buttons,
    lines: TESTS[s].lines.map((l) => lineOf(say, l)),
    ...testRules(s, ctx),
  }));
  const stages = [
    ...STAGES.map((s) => ({ ...s, who: s.who || "Everyone", lines: s.lines.map((l) => lineOf(say, l)) })),
    ...testStages,
    ...AFTER.map((s) => ({ ...s, who: "Everyone", lines: s.lines.map((l) => lineOf(say, l)) })),
  ];
  return {
    version: content.version ?? null,
    status: content.status || null,
    files: { wording: WORDING_FILE, rules: RULES_FILE, screens: SCREENS_FILE },
    devices: [
      { id: "computer", label: "Computer with a mouse", tests: computer.map(check.prettySetting) },
      { id: "touch", label: "Phone or tablet", tests: touch.map(check.prettySetting) },
      { id: "reader", label: "Screen reader user", tests: reader.map(check.prettySetting) },
    ],
    stages,
    phrases: (content.phrases || []).map((p) => (typeof p === "string" ? { text: p, kind: "any" } : { text: String(p.text || ""), kind: String(p.kind || "any") })),
    pictures: check.PICTURES,
    commands: Array.isArray(content.commands) ? content.commands : [],
    anytime: Object.entries(say).filter(([k]) => /^(size|theme|bold(On|Off)|pointer|voice|menu|back|skipped|notInTest|end|ended|keepGoing|nothingToEnd|cantHear|stopped|help)/.test(k)).map(([key, text]) => ({ key, text })),
  };
}
