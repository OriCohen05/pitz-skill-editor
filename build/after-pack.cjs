module.exports = ({ targets }) => {
  for (const target of targets) {
    if (target.name === 'portable') target.options.packElevateHelper = false;
  }
};
