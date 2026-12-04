const { getDefaultConfig, mergeConfig } = require("@react-native/metro-config");
const path = require("node:path");

module.exports = mergeConfig(getDefaultConfig(__dirname), {
  watchFolders: [path.resolve(__dirname, "../src")],
  resolver: {
    nodeModulesPaths: [path.resolve(__dirname, "node_modules")],
  },
});
