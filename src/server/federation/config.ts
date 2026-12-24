/** How often a node says that it is there, and when the Hub counts it as offline. */

const seconds = (value: string | undefined, least: number, most: number, usual: number) => {
  const given = Number(value?.trim() || usual);
  return Number.isInteger(given) && given >= least && given <= most ? given : usual;
};

export const heartbeatSeconds = () =>
  seconds(process.env.FEDERATION_HEARTBEAT_INTERVAL_SECONDS, 5, 3600, 60);

/** Never less than two heartbeats, or a node would be offline between one and the next. */
export const offlineSeconds = () =>
  Math.max(
    heartbeatSeconds() * 2,
    seconds(process.env.FEDERATION_OFFLINE_TIMEOUT_SECONDS, 10, 86_400, 180),
  );
