#!/usr/bin/env python3
"""Talk to the MD-7 Power In console (CDC control console or USB-Serial-JTAG).

The ESP Board Toolbar uses this around Monitor and Build+Flash+Monitor for
Board A, whose Power In port normally runs USB MIDI:

  hold <port>          keep sending `umd0` until the firmware confirms that USB
                       MIDI is held off.  After a flash reset the firmware is
                       still booting, so the first commands are lost.
  send <port> <line>   send one console command; used to restore USB MIDI with
                       `umd1` when the monitor exits.
"""
import argparse
import sys
import time

import serial

BAUD = 115200


def send(port, command, wait_ms=600, timeout=0.2):
    s = serial.Serial(port, BAUD, timeout=timeout)
    try:
        time.sleep(0.15)
        s.write((command + '\n').encode())
        s.flush()
        time.sleep(wait_ms / 1000.0)
        try:
            data = s.read(4096)
        except (serial.SerialException, OSError):
            return ''
        return data.decode('utf-8', 'replace')
    finally:
        try:
            s.close()
        except Exception:
            pass


def hold(port, seconds):
    """Send umd0 until the firmware logs that USB MIDI is held off."""
    deadline = time.time() + seconds
    while time.time() < deadline:
        try:
            reply = send(port, 'umd0', wait_ms=300)
            if 'USB MIDI on Power In OFF' in reply:
                return True
        except (serial.SerialException, OSError):
            pass
        time.sleep(0.15)
    return False


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest='action', required=True)
    sp = sub.add_parser('send', help='send one console command line')
    sp.add_argument('port')
    sp.add_argument('command')
    sp.add_argument('--wait-ms', type=int, default=600)
    hp = sub.add_parser('hold', help='retry umd0 until USB MIDI is held off')
    hp.add_argument('port')
    hp.add_argument('--seconds', type=float, default=8.0)
    args = parser.parse_args()

    try:
        if args.action == 'send':
            reply = send(args.port, args.command, args.wait_ms)
            if reply:
                print(reply, end='')
            return 0
        ok = hold(args.port, args.seconds)
        print('md7_console: USB MIDI held off' if ok else 'md7_console: no confirmation for umd0',
              file=sys.stderr)
        return 0 if ok else 1
    except (serial.SerialException, OSError) as e:
        print('md7_console: %s: %s' % (args.port, e), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
