declare module "mux.js/lib/mp4/transmuxer" {
  export interface TransmuxedSegment {
    type: "video" | "audio" | "combined";
    initSegment?: Uint8Array;
    data: Uint8Array;
  }

  export interface TransmuxerOptions {
    keepOriginalTimestamps?: boolean;
    remux?: boolean;
    baseMediaDecodeTime?: number;
  }

  export class Transmuxer {
    constructor(options?: TransmuxerOptions);
    on(event: "data", listener: (segment: TransmuxedSegment) => void): void;
    on(event: "done", listener: () => void): void;
    push(bytes: Uint8Array): void;
    flush(): void;
  }
}
