export type DrainResult = "graceful" | "forced";

export async function drainWithDeadline({
  stopGracefully,
  forceStop,
  activeDelivery,
  timeoutMilliseconds,
}: {
  stopGracefully: () => Promise<void>;
  forceStop: () => Promise<void>;
  activeDelivery: Promise<void> | null;
  timeoutMilliseconds: number;
}): Promise<DrainResult> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<false>((resolve) => {
    timeout = setTimeout(() => resolve(false), timeoutMilliseconds);
  });
  const graceful = Promise.all([
    stopGracefully(),
    activeDelivery ?? Promise.resolve(),
  ]).then(
    () => true as const,
    () => false as const,
  );

  const completed = await Promise.race([graceful, deadline]);
  if (timeout !== undefined) clearTimeout(timeout);
  if (completed) return "graceful";

  await forceStop();
  return "forced";
}
