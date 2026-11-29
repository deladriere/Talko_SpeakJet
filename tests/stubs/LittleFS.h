#pragma once

#include <cstdint>
#include <cstring>
#include <map>
#include <string>
#include <vector>

struct LittleFSConfig { explicit LittleFSConfig(bool) {} };
using FileData = std::vector<uint8_t>;

struct File {
  FileData *data;
  size_t offset = 0;
  explicit operator bool() const { return data != nullptr; }
  size_t size() const { return data->size(); }
  size_t read(uint8_t *dest, size_t count) {
    if (count > data->size() - offset) return 0;
    std::memcpy(dest, data->data() + offset, count);
    offset += count;
    return count;
  }
  size_t write(const uint8_t *source, size_t count) {
    data->insert(data->end(), source, source + count);
    return count;
  }
  void close() {}
};

struct FakeLittleFS {
  std::map<std::string, FileData> files;
  bool failRename = false;
  unsigned writes = 0;
  void setConfig(LittleFSConfig) {}
  bool begin() { return true; }
  bool format() { files.clear(); return true; }
  bool exists(const char *path) const { return files.count(path) != 0; }
  File open(const char *path, const char *mode) {
    if (*mode == 'w') {
      ++writes;
      files[path].clear();
    }
    return {exists(path) ? &files.at(path) : nullptr};
  }
  bool rename(const char *from, const char *to) {
    if (failRename || !exists(from)) return false;
    files[to] = std::move(files.at(from));
    files.erase(from);
    return true;
  }
  void remove(const char *path) { files.erase(path); }
};

inline FakeLittleFS LittleFS;
