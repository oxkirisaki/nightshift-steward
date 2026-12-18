export function getRuntimeInfo() {
  return {
    name: "nightshift-steward",
    version: "0.1.0",
    runtime: process.version,
    platform: process.platform,
  };
}
