import * as fs from 'fs';

/**
 * MD-7 USB port helpers.
 *
 * Board A's Power In port is a single ESP32-S3 USB PHY. Normally it runs the
 * USB MIDI + CDC composite, so the USB-Serial-JTAG console (the port esptool
 * flashes) is not enumerated. The firmware listens on the CDC control console
 * and releases the port when it receives "umd0" — that is how the toolbar
 * flashes Board A without asking for Settings → Developer → Debug Mode.
 */

export interface Md7Port {
    /** Path ready to open (macOS /dev/cu.* when the call-out node exists). */
    path: string;
    rawPath: string;
    manufacturer?: string;
    serialNumber?: string;
    vendorId?: string;
    productId?: string;
}

const VID_ESPRESSIF = '303a';
const PID_MD7_POWER_IN = '4d42';     // Board A: USB MIDI + CDC control composite
const PID_USB_SERIAL_JTAG = '1001';  // ESP32-S3 USB-Serial-JTAG / ROM console

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/** macOS lists /dev/tty.*; prefer /dev/cu.* (the call-out device tools use). */
export function normalizePortPath(portPath: string): string {
    if (process.platform === 'darwin' && portPath.startsWith('/dev/tty.')) {
        const cu = portPath.replace('/dev/tty.', '/dev/cu.');
        if (fs.existsSync(cu)) { return cu; }
    }
    return portPath;
}

function samePort(a: string, b: string): boolean {
    return normalizePortPath(a) === normalizePortPath(b);
}

/** The MD-7 Power In MIDI + CDC composite (USB serial port view). */
export function isMd7ControlPort(port: Md7Port): boolean {
    return (port.vendorId || '').toLowerCase() === VID_ESPRESSIF &&
           (port.productId || '').toLowerCase() === PID_MD7_POWER_IN;
}

/** An ESP32-S3 USB-Serial-JTAG console port (flashable). */
export function isUsbSerialJtagPort(port: Md7Port): boolean {
    return (port.vendorId || '').toLowerCase() === VID_ESPRESSIF &&
           (port.productId || '').toLowerCase() === PID_USB_SERIAL_JTAG;
}

/**
 * The CDC serial number is "MD7A-<12 hex>"; the USB-Serial-JTAG serial is the
 * same chip MAC as "AA:BB:CC:DD:EE:FF". This lets us pick Board A's console
 * port even when Board C's USB-Serial-JTAG port is also visible.
 */
export function usjSerialForControl(control: Md7Port): string | undefined {
    const match = (control.serialNumber || '').match(/^MD7A-([0-9A-Fa-f]{12})$/);
    if (!match) { return undefined; }
    const pairs = match[1].toUpperCase().match(/../g);
    return pairs ? pairs.join(':') : undefined;
}

export async function listMd7Ports(): Promise<Md7Port[]> {
    try {
        const { SerialPort } = await import('serialport');
        const ports = await SerialPort.list();
        return ports.map(p => ({
            path: normalizePortPath(p.path),
            rawPath: p.path,
            manufacturer: p.manufacturer,
            serialNumber: p.serialNumber,
            vendorId: p.vendorId,
            productId: p.productId,
        }));
    } catch {
        return [];
    }
}

/** Write one console line to the CDC control port (DTR asserted so the
 *  firmware sees the host as connected). */
export async function sendControlCommand(portPath: string, line: string): Promise<boolean> {
    try {
        const { SerialPort } = await import('serialport');
        const port = new SerialPort({
            path: portPath,
            baudRate: 115200,
            autoOpen: false,
        });
        await new Promise<void>((resolve, reject) => {
            port.open((err: Error | null) => (err ? reject(err) : resolve()));
        });
        try {
            await new Promise<void>(resolve => {
                try { port.set({ dtr: true, rts: true }, () => resolve()); } catch { resolve(); }
            });
            await sleep(120);
            await new Promise<void>((resolve, reject) => {
                port.write(`${line}\n`, (err?: Error | null) => (err ? reject(err) : resolve()));
            });
            await new Promise<void>(resolve => port.drain(() => resolve()));
        } finally {
            await new Promise<void>(resolve => {
                try { port.close(() => resolve()); } catch { resolve(); }
            });
        }
        return true;
    } catch {
        return false;
    }
}

export interface FlashPortResolution {
    /** Port to hand to esptool; undefined when Board A could not be reached. */
    port?: string;
    /** True when the resolved port differs from the configured one. */
    changed?: boolean;
    /** 'direct' = the configured port was live; 'woke' = USB MIDI was released with umd0. */
    via?: 'direct' | 'woke';
}

export interface ResolveFlashPortOptions {
    configuredPort: string;
    /**
     * Board A only: release Power In from USB MIDI with `umd0` when its
     * USB-Serial-JTAG console is not visible. Never set this for Board C —
     * a missing Board C port would otherwise end up flashing Board A.
     */
    wakeWithUmd0: boolean;
    /** How long to wait for the USB-Serial-JTAG port after umd0 (ms). */
    wakeTimeoutMs?: number;
    log?: (message: string) => void;
}

export async function resolveFlashPort(options: ResolveFlashPortOptions): Promise<FlashPortResolution> {
    const log = options.log ?? (() => {});
    const configured = options.configuredPort ? normalizePortPath(options.configuredPort) : '';
    let ports = await listMd7Ports();

    const findConfigured = () => configured
        ? ports.find(p => samePort(p.path, configured) || samePort(p.rawPath, configured))
        : undefined;
    const configuredEntry = findConfigured();

    // Configured port is live and is not the MD-7 Power In control interface:
    // use it directly (Board B, Board C, Board A in Debug Mode, etc.).
    if (configuredEntry && !isMd7ControlPort(configuredEntry)) {
        return { port: configuredEntry.path, changed: !samePort(configuredEntry.path, configured), via: 'direct' };
    }
    if (!options.wakeWithUmd0) {
        if (configuredEntry) { return {}; }   // a control port is not flashable
        return configured ? { port: configured } : {};  // let esptool report the missing port
    }

    // Board A: find the Power In control console. Prefer the configured path
    // when that is what was selected earlier; otherwise any MD-7 control port.
    const control = configuredEntry && isMd7ControlPort(configuredEntry)
        ? configuredEntry
        : ports.find(isMd7ControlPort);
    if (!control) {
        return {};
    }

    const before = new Set(ports.filter(isUsbSerialJtagPort).map(p => p.path));
    const expectedSerial = usjSerialForControl(control);
    log(`Board A: USB MIDI holds Power In — sending umd0 on ${control.path}`);

    if (!(await sendControlCommand(control.path, 'umd0'))) {
        return {};
    }

    const deadline = Date.now() + (options.wakeTimeoutMs ?? 6000);
    while (Date.now() < deadline) {
        await sleep(200);
        ports = await listMd7Ports();
        const usjPorts = ports.filter(isUsbSerialJtagPort);

        if (configured) {
            const sameAsConfigured = usjPorts.find(p =>
                samePort(p.path, configured) || samePort(p.rawPath, configured));
            if (sameAsConfigured) {
                return {
                    port: sameAsConfigured.path,
                    changed: !samePort(sameAsConfigured.path, configured),
                    via: 'woke',
                };
            }
        }
        if (expectedSerial) {
            const bySerial = usjPorts.find(p =>
                (p.serialNumber || '').toUpperCase() === expectedSerial);
            if (bySerial) {
                return { port: bySerial.path, changed: !samePort(bySerial.path, configured), via: 'woke' };
            }
        }
        const fresh = usjPorts.filter(p => !before.has(p.path));
        if (fresh.length === 1) {
            return { port: fresh[0].path, changed: !samePort(fresh[0].path, configured), via: 'woke' };
        }
    }

    log('Board A: USB-Serial-JTAG console did not appear after umd0');
    return {};
}
