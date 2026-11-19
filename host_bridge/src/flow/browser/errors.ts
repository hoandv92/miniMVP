/** Failures of the Chrome session, each with a Vietnamese cause and next step (Flow spec 3.2, FR-12). */
export enum FlowBrowserErrorCode {
  ChromeNotFound = "CHROME_NOT_FOUND",
  ChromeConnectFailed = "CHROME_CONNECT_FAILED",
  /** `restart()`: the module's Chrome did not exit within the bounded wait; nothing new was started. */
  ChromeCloseTimeout = "CHROME_CLOSE_TIMEOUT",
  CdpPortInvalid = "CDP_PORT_INVALID",
  ProfileDirInvalid = "PROFILE_DIR_INVALID",
  FlowUnreachable = "FLOW_UNREACHABLE",
}

export class FlowBrowserError extends Error {
  constructor(
    readonly code: FlowBrowserErrorCode,
    readonly message_vi: string,
    readonly action_vi: string,
  ) {
    super(code);
    this.name = "FlowBrowserError";
  }
}
