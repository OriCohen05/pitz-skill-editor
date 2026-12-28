const { rm } = require('node:fs/promises');
const { join } = require('node:path');

const UnusedFiles = [
  'dxcompiler.dll',
  'vk_swiftshader.dll',
  'vk_swiftshader_icd.json',
  'vulkan-1.dll',
];

module.exports = async ({ appOutDir, targets }) => {
  for (const target of targets) {
    if (target.name === 'portable') target.options.packElevateHelper = false;
  }
  await Promise.all(UnusedFiles.map((name) => rm(join(appOutDir, name))));
};
