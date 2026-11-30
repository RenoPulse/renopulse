import { SerialPort } from "serialport-rs";
import type { PortInfo } from "../types";

/** Драйвер USB-UART может не сразу отпускать COM-порт после предыдущего открытия. */
const OPEN_RETRIES = 3;
const OPEN_RETRY_DELAY_MS = 200;

export interface Transport {
  readonly kind: "serial" | "simulator";
  readonly label: string;
  open(): Promise<void>;
  close(): Promise<void>;
  write(text: string): Promise<void>;
  onData(handler: (chunk: string) => void): void;
  onClose(handler: (error?: Error) => void): void;
  readonly isOpen: boolean;
}

export class SerialTransport implements Transport {
  readonly kind = "serial" as const;
  readonly label: string;
  private port: SerialPort | null = null;
  private dataHandler: ((chunk: string) => void) | null = null;
  private closeHandler: ((error?: Error) => void) | null = null;
  private closing = false;

  constructor(
    readonly path: string,
    readonly baudRate: number,
  ) {
    this.label = `${path} @ ${baudRate}`;
  }

  get isOpen(): boolean {
    return this.port?.isOpen ?? false;
  }

  onData(handler: (chunk: string) => void): void {
    this.dataHandler = handler;
  }

  onClose(handler: (error?: Error) => void): void {
    this.closeHandler = handler;
  }

  async open(): Promise<void> {
    if (this.port) throw new Error("Порт уже открыт");

    for (let attempt = 0; attempt <= OPEN_RETRIES; attempt++) {
      const port = new SerialPort({
        path: this.path,
        baudRate: this.baudRate,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
        autoOpen: false,
        hupcl: false,
      });

      try {
        await port.openAsync();
      } catch (error) {
        if (attempt === OPEN_RETRIES || !isPermissionDenied(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, OPEN_RETRY_DELAY_MS));
        continue;
      }

      port.on("data", (buffer: Buffer) => {
        this.dataHandler?.(buffer.toString("latin1"));
      });
      port.on("error", (error: Error) => {
        this.closeHandler?.(error);
      });
      port.on("close", () => {
        if (!this.closing) this.closeHandler?.(new Error("Порт закрыт"));
      });

      this.port = port;
      return;
    }
  }

  async close(): Promise<void> {
    const port = this.port;
    this.port = null;
    if (!port) return;
    this.closing = true;
    try {
      if (port.isOpen) await port.closeAsync();
    } finally {
      this.closing = false;
    }
  }

  async write(text: string): Promise<void> {
    const port = this.port;
    if (!port?.isOpen) throw new Error("Порт не открыт");
    await port.writeAsync(text);
  }
}

function isPermissionDenied(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ERR_SERIALPORT_PERMISSION_DENIED";
}

const ADAPTER_HINT = /vlinker|v-linker|ftdi|silicon labs|cp210|ch340|ch910|usb[- ]?serial|obd/i;

export async function listSerialPorts(): Promise<PortInfo[]> {
  const ports = await SerialPort.list();
  return ports
    .map((port) => {
      const haystack = [port.manufacturer, port.friendlyName, port.pnpId]
        .filter(Boolean)
        .join(" ");
      return {
        path: port.path,
        manufacturer: port.manufacturer,
        friendlyName: port.friendlyName,
        vendorId: port.vendorId,
        productId: port.productId,
        likelyAdapter: ADAPTER_HINT.test(haystack),
      };
    })
    .sort((a, b) => {
      if (a.likelyAdapter !== b.likelyAdapter) return a.likelyAdapter ? -1 : 1;
      return a.path.localeCompare(b.path, undefined, { numeric: true });
    });
}
