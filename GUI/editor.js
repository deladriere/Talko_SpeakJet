"use strict";

const GUI_VERSION = "1.0";
const BANKS = "EFGHI";
const DEFAULT_SLOTS = 10;
const MAX_SLOTS = 16;
const LABEL_LIMIT = 32;
const SOUND_LIMIT = 64;
const encoder = new TextEncoder();
const labelDecoder = new TextDecoder("utf-8", { fatal: true });
const commandPalette = [
  { name: "FAST", color: "timing", help: "Shorten the next phoneme" },
  { name: "SLOW", color: "timing", help: "Lengthen the next phoneme" },
  { name: "STRESS", color: "voice", help: "Raise the next phoneme’s pitch and level" },
  { name: "RELAX", color: "voice", help: "Lower the next phoneme’s pitch and level" },
  { name: "BEND", code: 23, initial: 5, max: 15, color: "voice", help: "Change the voice character" },
  { name: "PITCH", code: 22, initial: 88, max: 255, color: "voice", help: "Set the pitch in Hz" },
  { name: "SPEED", code: 21, initial: 114, max: 127, color: "timing", help: "Set the speaking speed" },
  { name: "VOLUME", code: 20, initial: 96, max: 127, color: "level", help: "Set the volume" },
  { name: "REPEAT", code: 26, initial: 2, max: 255, color: "timing", help: "Repeat the next sound" },
  { name: "DELAY", label: "Pause", code: 30, initial: 3, max: 255, color: "timing", help: "Pause in 10 ms steps" },
  { name: "RESET", code: 31, color: "level", help: "Restore SpeakJet defaults" }
];
const commandsByName = new Map(commandPalette.map((command) => [command.name, command]));
const commandsByCode = new Map(commandPalette.filter(({ code }) => code !== undefined)
  .map((command) => [command.code, command]));
const soundNames = new Map(Object.entries(speakJetCodes).map(([name, code]) => [code, name]));

function toHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase() || "-";
}

function fromHex(value) {
  if (value === "-") return new Uint8Array();
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Talko sent invalid bank data.");
  return Uint8Array.from(value.match(/../g), (byte) => parseInt(byte, 16));
}

function tokens(text) {
  return text.replaceAll("\\", " ").trim().split(/\s+/).filter(Boolean).map((token) => token.toUpperCase());
}

function soundBytes(text, allowCommands = true) {
  const bytes = [];
  for (const token of tokens(text)) {
    const match = /^([A-Z0-9_]+)(?:\((\d{1,3})\))?$/.exec(token);
    if (!match) throw new Error("Check the SpeakJet command " + token + ".");
    const [, name, value] = match;
    const command = commandsByName.get(name);
    const code = command?.code ?? (Object.hasOwn(speakJetCodes, name) ? speakJetCodes[name] : undefined);
    if (code === undefined) throw new Error("Unknown SpeakJet mnemonic " + name + ".");
    if (!allowCommands && command?.code !== undefined) {
      throw new Error(name + " requires the current SpeakJet firmware.");
    }
    if (command?.max !== undefined) {
      if (value === undefined || Number(value) > command.max) {
        throw new Error(name + " needs a value from 0 to " + command.max + " in parentheses.");
      }
      bytes.push(code, Number(value));
    } else {
      if (value !== undefined) throw new Error(name + " takes no value.");
      bytes.push(code);
    }
  }
  return bytes;
}

function sounds(text, allowCommands = true) {
  const bytes = soundBytes(text, allowCommands);
  if (bytes.length > SOUND_LIMIT) throw new Error("A slot can use up to 64 SpeakJet bytes.");
  return bytes;
}

function decodeSounds(bytes) {
  const names = [];
  for (let index = 0; index < bytes.length; index++) {
    const command = commandsByCode.get(bytes[index]);
    const name = command?.name ?? soundNames.get(bytes[index]);
    if (name === undefined) throw new Error("Talko sent an unknown SpeakJet command.");
    if (command?.max !== undefined) {
      const value = bytes[++index];
      if (value === undefined || value > command.max) throw new Error("Talko sent an invalid value for " + name + ".");
      names.push(name + "(" + value + ")");
    } else {
      names.push(name);
    }
  }
  return notation(names);
}

function notation(names) {
  return names.map((name) => "\\" + name).join(" ");
}

let dictionary;
function getDictionary() {
  if (!dictionary) {
    const packed = Uint8Array.from(atob(speakJetLexicon), (char) => char.charCodeAt(0));
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
    dictionary = new Response(stream).json();
  }
  return dictionary;
}

// Based on the SpeakJet Translator's spelling-to-IPA and SpeakJet tables.
const spellingSounds = {
  th: "TH", sh: "SH", ch: "CH", ng: "NGE", ph: "FF", zh: "ZH",
  oo: "UW", ee: "IY", ay: "EYIY", oy: "OHIY", ow: "AW UH",
  iu: "IYUW", yu: "IYUW", er: "AXRR", ar: "AWRR", or: "OWRR",
  a: "AY", b: "BE", c: "KE", d: "DE", e: "EH", f: "FF", g: "GE",
  h: "HE", i: "IH", j: "JH", k: "KE", l: "LE", m: "MM", n: "NE",
  o: "AX", p: "PE", q: "KE", r: "RR", s: "SE", t: "TT", u: "UH",
  v: "VV", w: "WW", x: "KE SE", y: "IH", z: "ZZ"
};

function guessPronunciation(word) {
  const spelling = word.normalize("NFD").replace(/[\p{M}.'-]/gu, "");
  const guess = [];
  for (let index = 0; index < spelling.length;) {
    const pair = spelling.slice(index, index + 2);
    const letters = Object.hasOwn(spellingSounds, pair) ? pair : spelling[index];
    const reading = spellingSounds[letters];
    if (!reading) throw new Error("Could not convert “" + word + "”. Enter its SpeakJet phonemes by hand.");
    guess.push(...reading.split(" "));
    index += letters.length;
  }
  return guess;
}

async function pronunciation(text) {
  const lexicon = await getDictionary();
  const key = text.trim().normalize("NFKC").toLowerCase().replace(/[‘’]/g, "'");
  const lookup = (word) => Object.hasOwn(lexicon, word) ? lexicon[word] : null;
  const exact = lookup(key);
  if (exact) return { phones: exact.split(" "), guesses: [] };
  const words = key.match(/[\p{L}\p{N}][\p{L}\p{N}.'-]*(?:\(\d+\))?/gu) || [];
  if (!words.length) throw new Error("Enter a word or phrase to convert.");
  const phones = [];
  const guesses = [];
  for (const word of words) {
    const reading = lookup(word) || lookup(word.replace(/\.+$/, ""));
    if (phones.length) phones.push("P4");
    if (reading) {
      phones.push(...reading.split(" "));
    } else {
      phones.push(...guessPronunciation(word));
      guesses.push(word);
    }
  }
  return { phones, guesses };
}

const errorMessages = {
  BUSY: "Talko is playing or ERROR is held. Wait for it to finish, then try again.",
  STORAGE: "Talko could not read or write user-bank storage.",
  DATA: "Talko rejected the slot data. Check its label and phonemes.",
  TRANSACTION: "Talko lost the pending bank transfer. Try Save bank again.",
  COMMAND: "Talko rejected an editor command."
};

class LinkError extends Error {}

class ReplyError extends Error {
  constructor(code) {
    super(errorMessages[code] || "Talko returned an error.");
    this.code = code;
  }
}

class BankLink {
  constructor(port, onLost) {
    this.port = port;
    this.reader = port.readable.getReader();
    this.writer = port.writable.getWriter();
    this.open = true;
    this.listening = this.listen(onLost);
  }

  async listen(onLost) {
    const decoder = new TextDecoder();
    let frame = null;
    let line = "";
    try {
      while (this.open) {
        const { value, done } = await this.reader.read();
        if (done) break;
        // Console SAM messages and vocabulary replies have independent frames.
        // Plain playback labels and diagnostic lines do not match either frame.
        for (const char of decoder.decode(value, { stream: true })) {
          if (char === "\x1e") {
            frame = "";
          } else if (char === "\x1f") {
            if (frame?.startsWith("USER ") && !this.pending?.legacyStatus) this.finish(null, frame.slice(5));
            frame = null;
          } else if (frame !== null) {
            frame += char;
            if (frame.length > 230) frame = null;
          } else if (this.pending?.legacyStatus) {
            if (char === "\n") {
              if (line.startsWith("Talko_SpeakJet ")) this.finish(null, line.trim());
              line = "";
            } else if (line.length < 256) {
              line += char;
            }
          }
        }
      }
    } catch {
      // An unplugged port rejects the reader; handle it like an ended stream.
    } finally {
      this.reader.releaseLock();
      if (this.open) {
        this.finish(new LinkError("Talko disconnected."));
        onLost(this);
      }
    }
  }

  finish(error, reply) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (error) pending.reject(error);
    else if (reply.startsWith("ERR ")) pending.reject(new ReplyError(reply.slice(4)));
    else pending.resolve(reply);
  }

  request(command, legacyStatus = false) {
    return new Promise((resolve, reject) => {
      if (!this.open || this.pending) {
        reject(new LinkError("The serial connection is unavailable."));
        return;
      }
      const timeout = command === "INFO" ? 3500 : 5000;
      const timer = setTimeout(() => {
        const message = command === "INFO"
          ? "No editor response. Select the USB port for Talko SpeakJet 1.1 or later."
          : "Talko did not reply. Reconnect and read the bank to check its state.";
        this.finish(new LinkError(message));
      }, timeout);
      this.pending = { resolve, reject, timer, legacyStatus };
      const request = legacyStatus ? command : "USER " + command;
      this.writer.write(encoder.encode(request + "\n")).catch(() => {
        this.finish(new LinkError("Could not write to Talko. Reconnect and try again."));
      });
    });
  }

  async close() {
    if (!this.open) return;
    this.open = false;
    this.finish(new LinkError("Talko disconnected."));
    await this.reader.cancel().catch(() => {});
    await this.listening;
    this.writer.releaseLock();
    await this.port.close().catch(() => {});
  }
}

const elements = Object.fromEntries(
  ["banks", "slots", "slotHeading", "connectionState", "guiVersion", "firmwareId", "connect", "disconnect",
   "read", "save", "word", "respelling", "convert", "phonemes", "commands", "phonemePalette", "count",
   "preview", "clear", "status"].map((id) => [id, document.getElementById(id)])
);
const blank = () => ({ label: "", respelling: "", phonemes: "" });
const banks = Object.fromEntries(Array.from(BANKS, (name) => [
  name, { slots: Array.from({ length: MAX_SLOTS }, blank), index: 0, loaded: false, dirty: false }
]));
const slotNumber = (index) => String(index + 1).padStart(2, "0");

let selected = BANKS[0];
let link = null;
let storageReady = false;
let extendedCommands = false;
let activeSlots = DEFAULT_SLOTS;
let firmwareId = "";
let busy = false;
const current = () => banks[selected];
const slot = () => current().slots[current().index];

function status(message, error = false) {
  elements.status.textContent = message;
  elements.status.dataset.error = error;
}

function update() {
  const bank = current();
  bank.index = Math.min(bank.index, activeSlots - 1);
  const active = slot();
  let count = 0;
  let phonemeError = "";
  try {
    count = soundBytes(active.phonemes).length;
  } catch (error) {
    phonemeError = error.message;
  }
  bankButtons.forEach((button, index) => {
    const name = BANKS[index];
    button.setAttribute("aria-pressed", name === selected);
    button.textContent = name + (banks[name].dirty ? "*" : "");
    button.setAttribute("aria-label", "Bank " + name + (banks[name].dirty ? ", unsaved changes" : ""));
    button.disabled = busy;
  });
  slotButtons.forEach(({ li, button, name }, index) => {
    const label = bank.slots[index].label.trim();
    li.hidden = index >= activeSlots;
    name.textContent = label || "Empty";
    name.classList.toggle("empty", !label);
    button.setAttribute("aria-pressed", index === bank.index);
    button.disabled = busy;
  });
  elements.slotHeading.textContent = "Slot " + slotNumber(bank.index);
  if (elements.word.value !== active.label) elements.word.value = active.label;
  if (elements.respelling.value !== active.respelling) elements.respelling.value = active.respelling;
  if (elements.phonemes.value !== active.phonemes) elements.phonemes.value = active.phonemes;
  elements.count.textContent = phonemeError || count + " / " + SOUND_LIMIT + " bytes";
  elements.count.dataset.error = Boolean(phonemeError) || count > SOUND_LIMIT;
  insertButtons.forEach((button) => { button.disabled = busy; });
  elements.connectionState.textContent = link ? "Connected" : "Disconnected";
  elements.firmwareId.textContent = firmwareId || "—";
  elements.connect.disabled = busy || Boolean(link);
  elements.disconnect.disabled = busy || !link;
  elements.read.disabled = busy || !link || !storageReady;
  elements.save.disabled = busy || !link || !storageReady || !bank.dirty;
  elements.word.disabled = busy;
  elements.respelling.disabled = busy;
  elements.phonemes.disabled = busy;
  elements.convert.disabled = busy || !(active.respelling.trim() || active.label.trim());
  elements.clear.disabled = busy || (!active.label && !active.respelling && !active.phonemes);
  elements.preview.disabled = busy || !link || !count || count > SOUND_LIMIT;
}

function editSlot(fields) {
  Object.assign(slot(), fields);
  current().dirty = true;
  status("Bank " + selected + " has unsaved changes.");
  update();
}

async function disconnect(connection = link) {
  if (!connection) return;
  if (connection === link) {
    link = null;
    storageReady = false;
    extendedCommands = false;
    firmwareId = "";
    Object.values(banks).forEach((bank) => { bank.loaded = false; });
  }
  await connection.close();
}

async function operate(action) {
  if (busy) return;
  busy = true;
  update();
  try {
    await action();
  } catch (error) {
    if (error instanceof LinkError) await disconnect();
    status(error.message || String(error), true);
  } finally {
    busy = false;
    update();
  }
}

function bankReady(name, verb) {
  const used = banks[name].slots.slice(0, activeSlots).filter((item) => item.phonemes).length;
  status("Bank " + name + " " + verb + ". " + used + " of " + activeSlots + " slots used.");
}

async function readBank(name) {
  status("Reading bank " + name + "…");
  const slots = Array.from({ length: MAX_SLOTS }, blank);
  for (let index = 0; index < activeSlots; index++) {
    const reply = await link.request("READ " + name + " " + (index + 1));
    const [type, bank, number, label, data, extra] = reply.split(" ");
    if (type !== "SLOT" || bank !== name || number !== String(index + 1) || !label || !data || extra) {
      throw new Error("Talko replied with an unexpected slot.");
    }
    const labelBytes = fromHex(label);
    const bytes = fromHex(data);
    if (labelBytes.length > LABEL_LIMIT || bytes.length > SOUND_LIMIT ||
        Boolean(labelBytes.length) !== Boolean(bytes.length)) {
      throw new Error("Talko sent invalid bank data.");
    }
    const entry = { label: labelDecoder.decode(labelBytes), phonemes: decodeSounds(bytes), respelling: "" };
    const previous = banks[name].slots[index];
    if (previous.label === entry.label && previous.phonemes === entry.phonemes) {
      entry.respelling = previous.respelling;
    }
    slots[index] = entry;
  }
  Object.assign(banks[name], { slots, loaded: true, dirty: false });
  bankReady(name, "read");
}

function encodeSlot(item, index) {
  const label = item.label.trim();
  const labelBytes = encoder.encode(label);
  try {
    if (labelBytes.length > LABEL_LIMIT) throw new Error("The label can use up to 32 UTF-8 bytes.");
    if (/[\u0000-\u001f\u007f-\u009f]/.test(label)) throw new Error("The label contains a control character.");
    const bytes = sounds(item.phonemes, extendedCommands);
    if (Boolean(labelBytes.length) !== Boolean(bytes.length)) throw new Error("Enter both a label and phonemes, or clear the slot.");
    return toHex(labelBytes) + " " + toHex(bytes);
  } catch (error) {
    current().index = index;
    throw new Error("Slot " + slotNumber(index) + ". " + error.message);
  }
}

async function expect(command, expected) {
  if (await link.request(command) !== expected) throw new Error("Unexpected reply from Talko.");
}

async function saveBank(name) {
  const bank = banks[name];
  const active = bank.slots.slice(0, activeSlots);
  const encoded = active.map(encodeSlot);
  if (!bank.loaded && !confirm("Replace the active slots of bank " + name + " on Talko with this draft?")) return;
  status("Saving bank " + name + "…");
  await expect("BEGIN " + name, "OK BEGIN");
  for (const [index, entry] of encoded.entries()) {
    await expect("PUT " + name + " " + (index + 1) + " " + entry, "OK PUT");
  }
  await expect("SAVE " + name, "OK SAVE");
  active.forEach((item) => {
    item.label = item.label.trim();
    item.phonemes = decodeSounds(sounds(item.phonemes));
  });
  bank.loaded = true;
  bank.dirty = false;
  bankReady(name, "saved");
}

async function readDevice() {
  let found;
  try {
    found = /^DEVICE (\d+\.\d+) (normal|diagnostic) (\d+)$/.exec(await link.request("DEVICE"));
  } catch (error) {
    if (!(error instanceof ReplyError && error.code === "COMMAND")) throw error;
    // Earlier test builds identify themselves via the text STATUS command.
    const legacy = /^Talko_SpeakJet (\d+\.\d+) build=(normal|diagnostic)\b/.exec(await link.request("STATUS", true));
    if (legacy) found = [...legacy, MAX_SLOTS];
  }
  if (!found || Number(found[3]) < 1 || Number(found[3]) > MAX_SLOTS) {
    throw new LinkError("Talko returned an incompatible bank layout.");
  }
  const [, version, build, slotCount] = found;
  activeSlots = Number(slotCount);
  firmwareId = "Talko SpeakJet " + version + (build === "diagnostic" ? " (diagnostic)" : "");
}

async function connect() {
  if (!navigator.serial) {
    throw new Error("USB serial needs Chrome or Edge on desktop. Open the editor over HTTPS or from a local file.");
  }
  const port = await navigator.serial.requestPort();
  await port.open({ baudRate: 115200 });
  try {
    await port.setSignals({ dataTerminalReady: true });
    link = new BankLink(port, (connection) => {
      if (connection !== link) return;
      void disconnect(connection).then(() => {
        status("Talko disconnected. Unsaved changes are still in the editor.");
        update();
      });
    });
  } catch (error) {
    await port.close().catch(() => {});
    throw error;
  }

  status("Checking Talko SpeakJet…");
  const info = await link.request("INFO");
  if (info !== "INFO 1 READY" && info !== "INFO 1 UNAVAILABLE") {
    throw new LinkError("This Talko uses an incompatible editor protocol.");
  }
  storageReady = info === "INFO 1 READY";
  await readDevice();
  try {
    extendedCommands = await link.request("CAPS") === "CAPS COMMANDS";
  } catch (error) {
    // Earlier test builds use the same bank protocol and may lack CAPS.
    if (!(error instanceof ReplyError && error.code === "COMMAND")) throw error;
  }
  if (!storageReady) status(errorMessages.STORAGE + " Preview is still available.", true);
  else if (!current().dirty) await readBank(selected);
  else status("Connected. Bank " + selected + " has a local draft.");
}

function insertToken(name, initial) {
  const field = elements.phonemes;
  let position = field.selectionEnd;
  // Keep tokens intact. A caret inside a phoneme inserts before it.
  // A highlighted value, such as the number in BEND(5), stays intact.
  for (const token of field.value.matchAll(/\\?[^\\\s]+/g)) {
    const tokenEnd = token.index + token[0].length;
    if (position > token.index && position < tokenEnd) {
      position = field.selectionStart === position ? token.index : tokenEnd;
      break;
    }
  }
  const before = position > 0 && !/\s/.test(field.value[position - 1]) ? " " : "";
  const after = position === field.value.length || !/\s/.test(field.value[position]) ? " " : "";
  const value = initial === undefined ? "" : String(initial);
  const token = name + (value ? "(" + value + ")" : "");
  const insert = before + notation([token]) + after;
  field.setRangeText(insert, position, position, "end");
  editSlot({ phonemes: field.value });
  field.focus({ preventScroll: true });
  if (value) {
    const valueStart = position + before.length + name.length + 2;
    field.setSelectionRange(valueStart, valueStart + value.length);
  }
}

const commandButtons = commandPalette.map((command) => {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "command " + command.color;
  button.textContent = command.label || command.name[0] + command.name.slice(1).toLowerCase();
  button.title = command.help + (command.max === undefined ? "" : " (0–" + command.max + ")");
  button.addEventListener("click", () => insertToken(command.name, command.initial));
  elements.commands.append(button);
  return button;
});

// These non-overlapping ranges cover the Talko's 72 native phonemes.
const phonemeGroups = [
  { label: "Vowels", first: 128, last: 139 },
  { label: "Other voiced", first: 140, last: 169 },
  { label: "Voiced stops", first: 170, last: 181 },
  { label: "Voiceless", first: 182, last: 199 }
];

const phonemeButtons = phonemeGroups.flatMap(({ label, first, last }) => {
  const group = document.createElement("section");
  group.className = "phoneme-group";
  const heading = document.createElement("h3");
  heading.id = "phonemes-" + first;
  heading.textContent = label;
  group.setAttribute("aria-labelledby", heading.id);
  const keys = document.createElement("div");
  keys.className = "phoneme-keys";

  const buttons = Array.from({ length: last - first + 1 }, (_, index) => {
    const name = soundNames.get(first + index);
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = name;
    button.addEventListener("click", () => insertToken(name));
    keys.append(button);
    return button;
  });
  group.append(heading, keys);
  elements.phonemePalette.append(group);
  return buttons;
});

const insertButtons = [...commandButtons, ...phonemeButtons];

const bankButtons = Array.from(BANKS, (name) => {
  const button = document.createElement("button");
  button.type = "button";
  button.addEventListener("click", () => void operate(async () => {
    selected = name;
    update();
    const bank = current();
    if (bank.dirty) status("Bank " + name + " has unsaved changes.");
    else if (link && storageReady && !bank.loaded) await readBank(name);
    else if (bank.loaded) bankReady(name, "read");
    else status("Bank " + name + " selected. Connect Talko to read or save it.");
  }));
  elements.banks.append(button);
  return button;
});

const slotButtons = Array.from({ length: MAX_SLOTS }, (_, index) => {
  const li = document.createElement("li");
  const button = document.createElement("button");
  button.type = "button";
  const number = document.createElement("span");
  number.className = "slot-number";
  number.textContent = slotNumber(index);
  const name = document.createElement("span");
  name.className = "slot-label";
  button.append(number, name);
  li.append(button);
  elements.slots.append(li);
  button.addEventListener("click", () => {
    current().index = index;
    update();
  });
  return { li, button, name };
});

elements.connect.addEventListener("click", () => void operate(connect));
elements.disconnect.addEventListener("click", () => void operate(async () => {
  await disconnect();
  status("Disconnected. You can now open Talko in Console.");
}));
elements.read.addEventListener("click", () => void operate(async () => {
  if (!current().dirty || confirm("Discard unsaved changes in bank " + selected + " and read from Talko?")) {
    await readBank(selected);
  }
}));
elements.save.addEventListener("click", () => void operate(() => saveBank(selected)));
elements.word.addEventListener("input", () => editSlot({ label: elements.word.value }));
elements.respelling.addEventListener("input", () => {
  slot().respelling = elements.respelling.value;
  update();
});
elements.phonemes.addEventListener("input", () => editSlot({ phonemes: elements.phonemes.value }));
elements.clear.addEventListener("click", () => editSlot(blank()));
elements.convert.addEventListener("click", () => void operate(async () => {
  const { phones, guesses } = await pronunciation(slot().respelling.trim() || slot().label);
  const phonemes = notation(phones);
  sounds(phonemes);
  editSlot({ phonemes });
  if (guesses.length) status("Approximate pronunciation for " + guesses.join(", ") + ". Preview and adjust before saving.");
}));
elements.preview.addEventListener("click", () => void operate(async () => {
  const hex = toHex(sounds(slot().phonemes, extendedCommands));
  await expect("PREVIEW " + hex, "OK PREVIEW");
  status("Preview sent to Talko.");
}));

elements.guiVersion.textContent = GUI_VERSION;
update();
