const { withInfoPlist } = require('expo/config-plugins');

/**
 * O plugin do `expo-task-manager` acrescenta `fetch` em `UIBackgroundModes` sem
 * condição. O app usa o task manager só para a localização com a tela bloqueada e
 * não faz busca em segundo plano. A diretriz 2.5.4 da App Store recusa modos que o
 * app não usa, então este plugin tira `fetch` e deixa os outros modos.
 */
module.exports = function withoutBackgroundFetch(config) {
  return withInfoPlist(config, (config) => {
    const modes = config.modResults.UIBackgroundModes;
    if (Array.isArray(modes)) {
      config.modResults.UIBackgroundModes = modes.filter((mode) => mode !== 'fetch');
    }
    return config;
  });
};
