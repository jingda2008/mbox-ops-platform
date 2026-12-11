// Both the upload builder and the telemetry endpoint consume this package identifier.
export function isWechatPackageVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 128
    && /^\d+\.\d+\.\d+(?:-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i.test(value)
}
