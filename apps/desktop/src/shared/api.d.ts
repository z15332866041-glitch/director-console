export interface DcApi {
  app: {
    getVersion(): Promise<string>
    isDev(): Promise<boolean>
  }
}

declare global {
  interface Window {
    dc: DcApi
  }
}

export {}
