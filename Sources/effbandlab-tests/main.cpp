// Run with "swift run -c release effbandlab-tests". Optional group names
// select individual test groups, e.g. "effbandlab-tests concurrency".
#include "checks.hpp"

#include <cstdio>
#include <cstring>

int main(int argc, char **argv) {
  const struct Group { const char *name; void (*run)(); } groups[] = {
      {"api", test::api}, {"filters", test::filters}, {"metering", test::metering},
      {"rendering", test::rendering}, {"ceilings", test::ceilings}, {"matching", test::matching},
      {"decode", test::wavDecode}, {"export", test::wavExport}, {"flac", test::flac}, {"resample", test::resampling},
      {"transport", test::transport}, {"comparison", test::comparison}, {"concurrency", test::concurrency}};
  int run = 0, failed = 0;
  for (int i = 1; i < argc; ++i) {
    if (std::none_of(std::begin(groups), std::end(groups),
                     [&](const Group &g) { return std::strcmp(argv[i], g.name) == 0; })) {
      std::fprintf(stderr, "Unknown test group %s\n", argv[i]);
      return 2;
    }
  }
  for (const auto &g : groups) {
    if (argc > 1 && std::none_of(argv + 1, argv + argc,
                                 [&](const char *arg) { return std::strcmp(arg, g.name) == 0; }))
      continue;
    ++run;
    try {
      g.run();
      std::printf("PASS  %s\n", g.name);
    } catch (const std::exception &e) {
      ++failed;
      std::fprintf(stderr, "FAIL  %s  %s\n", g.name, e.what());
    }
  }
  std::printf("%d/%d test groups passed\n", run - failed, run);
  return failed ? 1 : 0;
}
