#include <cassert>
#include <cstdio>
#include "stubs/Arduino.h"
#include "stubs/LittleFS.h"
uint32_t testNow=0;bool testPins[32]{};int testAdc[32]{},testPwm[32]{};
namespace TalkoStartup{constexpr uint8_t Point=10;}
extern "C" const uint8_t _FS_start = 0xff, _FS_end = 0xff;
#define TALKO_CONSOLE_HOST
#include "../src/audio.cpp"
static void pump(unsigned n=350){while(n--){++testNow;serviceConsole();}}
static void command(const char *s){Serial.input+=s;Serial.input+='\n';pump();}
static void user(const std::string &body, const std::string &reply) {
  Serial.output.clear();
  command(("USER " + body).c_str());
  if (Serial.output.find("\x1eUSER " + reply + "\x1f") == std::string::npos) {
    fprintf(stderr, "USER %s: expected %s, got %s\n", body.c_str(), reply.c_str(), Serial.output.c_str());
    assert(false);
  }
}
static void putBank(char bank, const std::string &first) {
  std::string name(1, bank);
  user("BEGIN " + name, "OK BEGIN");
  user("PUT " + name + " 1 " + first, "OK PUT");
  for (unsigned item = 2; item <= UserBanks::Slots; ++item) {
    user("PUT " + name + " " + std::to_string(item) + " - -", "OK PUT");
  }
}
static void playAndConsume() {
  testSpin = []() { nextDuty(); serviceConsole(); };
  loop1();
  testSpin = nullptr;
  pump();
}
static void testUserBanks() {
  user("INFO", "INFO 1 READY");
  user("CAPS", "CAPS COMMANDS");
  user("DEVICE", "DEVICE 1.1 normal 10");
  user("READ I 10", "SLOT I 10 - -");
  user("READ I 11", "ERR COMMAND");
  user("READ I 16", "ERR COMMAND");
  command("PLAY 18 11");
  assert(!audioBusy());
  user("BEGIN E", "OK BEGIN");
  user("PUT E 1 1E 80", "ERR DATA"); // Control character in label.
  user("PUT E 1 C080 80", "ERR DATA"); // Overlong UTF-8.
  user("PUT E 1 41 17", "ERR DATA"); // Missing Bend value.
  user("PUT E 1 41 171080", "ERR DATA"); // Bend above its range.
  user("PUT E 1 41 148080", "ERR DATA"); // Volume above its range.
  user("PUT E 1 41 1500FF", "ERR DATA"); // End byte as an opcode.
  user("PUT E 1 41 180780", "ERR DATA"); // Port command.
  user("PUT E 1 41 808", "ERR DATA"); // Odd-length hex.
  user("PUT E 1 41 87", "OK PUT");
  user("PUT E 11 41 87", "ERR COMMAND");
  user("SAVE E", "ERR TRANSACTION");
  assert(LittleFS.writes == 0);
  user("READ E 1", "SLOT E 1 - -");
  Serial.connected = false;
  pump();
  Serial.connected = true;
  user("PUT E 2 - -", "ERR TRANSACTION");

  // Simulate data from a sixteen-slot firmware. The first ten slots
  // read directly from this file and a ten-slot save preserves its format.
  UserBanks::BankData previous{};
  previous.slots[0] = {"OLD", 1, {128}};
  previous.slots[15] = {"SPARE", 1, {128}};
  assert(UserBanks::Storage::save(0, previous));
  UserBanks::begin();
  user("READ E 1", "SLOT E 1 4F4C44 80");
  putBank('E', "414C5245414459 889107170B9482AE1F80");
  user("SAVE E", "OK SAVE");
  user("READ E 1", "SLOT E 1 414C5245414459 889107170B9482AE1F80");
  assert(UserBanks::Storage::read(0, previous) == UserBanks::Storage::Result::Loaded);
  assert(std::string(previous.slots[15].label) == "SPARE");
  const std::string maximumLabel(64, '4'), maximumSound(128, '8');
  putBank('I', maximumLabel + " " + maximumSound);
  triggerAudio(0, 0, PlaybackMode::Speech);
  user("PREVIEW 8880", "ERR BUSY");
  user("SAVE I", "ERR BUSY");
  Request pending;
  assert(queue_try_remove(&requests, &pending));
  user("SAVE I", "OK SAVE");
  Serial.writeLimit = 1;
  user("READ I 1", "SLOT I 1 " + maximumLabel + " " + maximumSound);
  Serial.writeLimit = 4096;

  // Interrupted or failed saves leave the current bank playable and durable.
  putBank('E', "425945 80");
  LittleFS.failRename = true;
  user("SAVE E", "ERR STORAGE");
  LittleFS.failRename = false;
  UserBanks::begin();
  user("READ E 1", "SLOT E 1 414C5245414459 889107170B9482AE1F80");
  user("READ I 1", "SLOT I 1 " + maximumLabel + " " + maximumSound);

  // Render a saved entry and consume the audio ring with the Console open.
  setup1();
  Serial.output.clear();
  command("\x1eSAM\x1f");
  command("PLAY 14 1");
  playAndConsume();
  assert(Serial.output.find("ALREADY\r\n") != std::string::npos);
  assert(Serial.output.find("\x1eSAM:AA\x1f") != std::string::npos);
  assert(Serial.output.find("\x1eSAM:IY\x1f") != std::string::npos);
  assert(Serial.output.find("STOP\r\n") != std::string::npos);

  // Preview uses the same renderer for an unsaved sequence.
  user("PREVIEW 1E", "ERR DATA");
  user("PREVIEW 14601572165817051A021E031F80", "OK PREVIEW");
  playAndConsume();
  assert(Serial.output.find("RAW\r\n") != std::string::npos);
  assert(Serial.output.find("\x1eSAM:IY\x1f") != std::string::npos);

  // 255 may be a parameter byte even though it is rejected as an opcode.
  user("PREVIEW 16FF80", "OK PREVIEW");
  playAndConsume();
  assert(Serial.output.find("\x1eSAM:IY\x1f") != std::string::npos);

  LittleFS.files.at("/user-I.bank").back() ^= 1;
  UserBanks::begin();
  user("READ I 1", "ERR STORAGE");
  user("READ E 1", "SLOT E 1 414C5245414459 889107170B9482AE1F80");
  sj_free(chip);
}
static void label(uint8_t bank,uint8_t item){PlaybackEvent e{uint16_t((bank<<8)|(item+1))};assert(queue_try_add(&playbackEvents,&e));}
static void stop(){PlaybackEvent e{0};assert(queue_try_add(&playbackEvents,&e));}
int main(){
 setupAudio();pump();assert(Serial.output.empty());
 PanelControls controls;setPanelControls(controls,true);pump();assert(Serial.output.empty());
 label(0,0);stop();label(0,0);stop();pump();assert(Serial.output=="HELLO\r\nHELLO\r\n");Serial.output.clear();
 // STOP as a vocabulary label is retained; automatic end markers are omitted.
 label(0,9);stop();label(13,0);stop();pump();assert(Serial.output=="STOP\r\nDTMF_0\r\n");Serial.output.clear();
 Report report{{0,0,0,PlaybackMode::Speech},Event::Done};assert(queue_try_add(&reports,&report));pump();assert(Serial.output.empty());
 command("STATUS");assert(Serial.output.find("Talko_SpeakJet 1.1 build=normal")!=std::string::npos);assert(Serial.output.find("PANEL ")!=std::string::npos);Serial.output.clear();
 pump();setPanelControls(controls,true);pump();assert(Serial.output.empty());
 command("STATS ON");assert(queue_try_add(&reports,&report));stop();pump();assert(Serial.output.find("RESULT ")!=std::string::npos);assert(Serial.output.find("STOP\r\n")!=std::string::npos);Serial.output.clear();
 // Disconnect restores the labels-only default even after diagnostic use.
 Serial.connected=false;pump();Serial.connected=true;pump();assert(Serial.output.empty());
 assert(queue_try_add(&reports,&report));label(0,5);stop();Serial.writeLimit=1;pump();assert(Serial.output=="YES\r\n");Serial.output.clear();Serial.writeLimit=4096;
 command("\x1eSAM\x1f");assert(Serial.output.find("\x1eSAM:-\x1f")!=std::string::npos);Serial.output.clear();
 Serial.connected=false;pump();Serial.connected=true;label(0,6);stop();pump();assert(Serial.output=="NO\r\n");
 testUserBanks();
 puts("Actual serial service: labels only by default, no banner/PANEL/STOP, explicit diagnostics/animation, reconnect reset and bounded writes OK");
}
