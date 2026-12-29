# pill.link end-to-end benchmark

Commit `8d9239d98bf8335de9abe7a1797ce7fe77ca5ef7` · pill-link `e4f3b34c4c6755ac767811ab3768d2167c7fcef8` · 2026-12-29T16:43:17.187Z · full · 8 × AMD EPYC · 15.6 GiB · node v24.23.0

RTT is device to hub and back, half on each leg. What each number means: [README](../README.md).

Each number is the middle one of 3 rounds; a range is the lowest and highest round.

## Cloudflare relay (workerd)

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 8.56 | 5.76 – 10.85 | 11.22 | 11.23 | 8.05 – 28.32 | 15 |  |
| `connect.plk2_handshake` | ms | 3.41 | 1.65 – 3.92 | 5.42 | 5.45 | 2.84 – 41.8 | 15 |  |
| `connect.hello_to_welcome` | ms | 14.77 | 7.7 – 18.19 | 24 | 25.63 | 8.48 – 73.26 | 15 |  |
| `connect.catch_up` | ms | 42.95 | 28.69 – 46.13 | 50.97 | 52.12 | 36.88 – 190.41 | 15 |  |
| `connect.total` | ms | 72.7 | 44.34 – 95.45 | 90.46 | 93.89 | 55.64 – 332.6 | 15 |  |
| `reconnect.ws_open` | ms | 6.62 | 6.16 – 9.09 | 7.75 | 8.03 | 7.83 – 29.32 | 30 |  |
| `reconnect.plk2_handshake` | ms | 2.85 | 1.84 – 4.69 | 3.66 | 3.7 | 2.84 – 8.11 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 10.88 | 6.86 – 15.54 | 17.35 | 18.08 | 11.44 – 18.65 | 30 |  |
| `reconnect.catch_up` | ms | 4.7 | 3.04 – 9.76 | 8.39 | 9.76 | 4.17 – 14.82 | 30 |  |
| `reconnect.total` | ms | 24.81 | 17.96 – 39.36 | 35.76 | 38.45 | 25.58 – 60.85 | 30 |  |
| `read.idle` | ms | 9.26 | 7.59 – 15.82 | 21.48 | 31.62 | 27.56 – 197.32 | 900 |  |
| `read.under_download` | ms | 138.83 | 125.93 – 241.42 | 301.4 | 438.8 | 368.84 – 481.35 | 900 | load_MBps 28.61 · p99_over_idle 13.38 |
| `read.under_upload` | ms | 54.15 | 49.67 – 108.21 | 159.85 | 250.8 | 160.3 – 428.38 | 900 | load_MBps 62.38 · p99_over_idle 5.82 |
| `command.idle` | ms | 7.63 | 7.39 – 13.79 | 64.72 | 133.45 | 38.61 – 143.1 | 900 |  |
| `command.under_download` | ms | 166.63 | 132.57 – 208.39 | 416.99 | 485.19 | 305.46 – 648.68 | 900 | load_MBps 25.69 · p99_over_idle 4.53 |
| `command.under_upload` | ms | 66.02 | 55.27 – 82.26 | 210.43 | 283.79 | 120.03 – 334.51 | 900 | load_MBps 56.99 · p99_over_idle 2.34 |
| `bulk.download` | MB/s | 32.68 | 25.41 – 33.83 | 33.75 | 33.77 | 28.84 – 35.88 | 15 | hub_cpu_ms_per_mib 15.4 · fragment 524,288 |
| `bulk.upload` | MB/s | 64.38 | 61.22 – 68.09 | 67.94 | 68.44 | 68.32 – 73.5 | 15 | hub_cpu_ms_per_mib 19.4 · fragment 524,288 |
| `wire.up.512.ratio` | wire/plain | 1 | 1 – 1 | 1 | 1 | 1 – 1 | 24 | plain_bytes 732 · fragment 524,288 |
| `wire.up.512.encode` | µs | 4.5 | 4.3 – 4.8 | 7.3 | 48.5 | 40.4 – 191.9 | 900 |  |
| `wire.up.8192.ratio` | wire/plain | 1 | 1 – 1 | 1 | 1 | 1 – 1 | 24 | plain_bytes 8,697 · fragment 524,288 |
| `wire.up.8192.encode` | µs | 52.5 | 32.3 – 62.7 | 205.1 | 340 | 170.2 – 345.9 | 900 |  |
| `wire.up.65536.ratio` | wire/plain | 1 | 1 – 1 | 1 | 1 | 1 – 1 | 24 | plain_bytes 67,448 · fragment 524,288 |
| `wire.up.65536.encode` | µs | 636.8 | 464.5 – 682.1 | 814.1 | 1,057.6 | 960.9 – 1,335 | 900 |  |
| `wire.down.catch_up.ratio` | wire/plain | 0.307 | 0.306 – 0.308 | – | – | – | 37 | wire_bytes 244,351 · plain_bytes 796,711 |
| `wire.down.catch_up.decode` | ms | 11.95 | 11.22 – 14.49 | 31.86 | 34.77 | 34.07 – 66.8 | 90 |  |
| `streams.open.hub_memory_each` | KiB | 738 | 737 – 749 | – | – | – | 150 | hub_mib_before 170.1 · hub_mib_open 206.1 |
| `streams.open.hub_cpu_each` | ms | 29.4 | 27.6 – 41.2 | – | – | – | 150 | wall_ms_each 127.6 |
| `streams.reading.hub_peak_each` | KiB | 4,143 | 3,965 – 4,210 | – | – | – | 150 | hub_mib_peak 372.4 |
| `streams.reading.MBps` | MB/s | 37.41 | 32.59 – 37.91 | – | – | – | 150 | hub_cpu_ms_per_mib 17.6 |
| `streams.closed.hub_memory_left` | MiB | 103.3 | 94.4 – 107.4 | – | – | – | 150 |  |

### 80 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 129.69 | 127.78 – 130.5 | 130.37 | 130.43 | 128.25 – 133.41 | 15 |  |
| `connect.plk2_handshake` | ms | 87.66 | 86.31 – 91.34 | 90.53 | 91.03 | 86.58 – 119.06 | 15 |  |
| `connect.hello_to_welcome` | ms | 96.18 | 92.01 – 96.34 | 123.87 | 127.7 | 93.52 – 178.69 | 15 |  |
| `connect.catch_up` | ms | 40.8 | 32.55 – 64.67 | 73.24 | 74.06 | 55.42 – 240.73 | 15 |  |
| `connect.total` | ms | 358.98 | 338.91 – 381.8 | 482.1 | 501.33 | 360.86 – 586.37 | 15 |  |
| `reconnect.ws_open` | ms | 129.66 | 128.14 – 136.99 | 179.71 | 202.11 | 131.74 – 222.1 | 30 |  |
| `reconnect.plk2_handshake` | ms | 87.51 | 86.63 – 91.89 | 89.88 | 90.41 | 88.57 – 103.44 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 95.58 | 95.09 – 106.82 | 122.96 | 127.39 | 118.85 – 147.76 | 30 |  |
| `reconnect.catch_up` | ms | 4.03 | 3.85 – 16.76 | 75.74 | 84.08 | 9.89 – 164.52 | 30 |  |
| `reconnect.total` | ms | 319.99 | 314.58 – 364.53 | 426.57 | 433.07 | 342.3 – 500.21 | 30 |  |
| `read.idle` | ms | 92.22 | 90.5 – 95.6 | 130.11 | 192.89 | 96.01 – 233.18 | 900 |  |
| `read.under_download` | ms | 175.9 | 165.72 – 200.82 | 294.1 | 360.18 | 324.39 – 400.56 | 900 | load_MBps 18.58 · p99_over_idle 1.68 |
| `read.under_upload` | ms | 102.28 | 97.65 – 103.17 | 174.89 | 231.5 | 212.42 – 270.07 | 900 | load_MBps 25.26 · p99_over_idle 1.2 |
| `command.idle` | ms | 92.87 | 90.24 – 92.87 | 177.17 | 217.96 | 173.07 – 371.19 | 900 |  |
| `command.under_download` | ms | 183.06 | 175.47 – 246.95 | 343.53 | 445.54 | 361.64 – 561.78 | 900 | load_MBps 17.82 · p99_over_idle 2.57 |
| `command.under_upload` | ms | 121.01 | 97.03 – 149.62 | 287.1 | 379.36 | 219.53 – 401.47 | 900 | load_MBps 24.04 · p99_over_idle 1.27 |
| `bulk.download` | MB/s | 18.47 | 18.19 – 20.31 | 19.92 | 20.03 | 18.83 – 21.06 | 15 | hub_cpu_ms_per_mib 15.8 · fragment 524,288 |
| `bulk.upload` | MB/s | 25.85 | 25.76 – 26.96 | 26.19 | 26.25 | 26.12 – 27.03 | 15 | hub_cpu_ms_per_mib 18.8 · fragment 524,288 |

### 250 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 384.24 | 383.87 – 389.01 | 390.1 | 390.27 | 384.32 – 418.22 | 15 |  |
| `connect.plk2_handshake` | ms | 257.72 | 256.65 – 258.85 | 258.64 | 258.76 | 257.08 – 262.42 | 15 |  |
| `connect.hello_to_welcome` | ms | 265.22 | 263.97 – 276.38 | 266.24 | 266.36 | 265.47 – 288.73 | 15 |  |
| `connect.catch_up` | ms | 36.46 | 33.38 – 51.66 | 82.12 | 84.33 | 54.54 – 118.57 | 15 |  |
| `connect.total` | ms | 945.94 | 936.49 – 973.65 | 1,012.68 | 1,022.11 | 977.71 – 1,023.16 | 15 |  |
| `reconnect.ws_open` | ms | 384.13 | 384.07 – 389.29 | 396.04 | 396.68 | 391.33 – 451.86 | 30 |  |
| `reconnect.plk2_handshake` | ms | 258.07 | 257.14 – 259.52 | 268.79 | 270.79 | 264.86 – 308.96 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 264.43 | 263.44 – 272.55 | 291.75 | 295.68 | 281.84 – 311.17 | 30 |  |
| `reconnect.catch_up` | ms | 4.47 | 3.75 – 9.24 | 23.19 | 34.02 | 14.59 – 93.69 | 30 |  |
| `reconnect.total` | ms | 915.56 | 909.16 – 931.77 | 973.83 | 978.66 | 978.27 – 1,036.72 | 30 |  |
| `read.idle` | ms | 262.15 | 259.9 – 267.76 | 273.4 | 283.17 | 265.55 – 332.53 | 900 |  |
| `read.under_download` | ms | 283.72 | 270.26 – 288.52 | 375.59 | 398.94 | 368.71 – 458.04 | 900 | load_MBps 10.04 · p99_over_idle 1.39 |
| `read.under_upload` | ms | 262.67 | 261.02 – 266.07 | 339.65 | 404.29 | 347.92 – 408.49 | 900 | load_MBps 11.52 · p99_over_idle 1.31 |
| `command.idle` | ms | 260.96 | 260.69 – 263.05 | 286.94 | 325.74 | 305.39 – 394.62 | 900 |  |
| `command.under_download` | ms | 290.72 | 287.85 – 298.5 | 396.43 | 473.85 | 397.18 – 983.63 | 900 | load_MBps 9.93 · p99_over_idle 1.55 |
| `command.under_upload` | ms | 262.67 | 260.79 – 263.8 | 341.06 | 400.6 | 399.26 – 500.1 | 900 | load_MBps 11.31 · p99_over_idle 1.31 |
| `bulk.download` | MB/s | 10.27 | 10.15 – 10.44 | 10.51 | 10.51 | 10.23 – 10.74 | 15 | hub_cpu_ms_per_mib 16.6 · fragment 524,288 |
| `bulk.upload` | MB/s | 11.43 | 11.42 – 11.54 | 11.62 | 11.63 | 11.49 – 11.76 | 15 | hub_cpu_ms_per_mib 20.4 · fragment 524,288 |

## Self-hosted relay (Rust)

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 1.96 | 1.84 – 5.12 | 3.97 | 4.29 | 2.44 – 22.28 | 15 |  |
| `connect.plk2_handshake` | ms | 1.27 | 0.9 – 3.14 | 2.45 | 2.46 | 2.1 – 15.07 | 15 |  |
| `connect.hello_to_welcome` | ms | 8.33 | 7.25 – 14.6 | 12.54 | 13.44 | 9.51 – 44.65 | 15 |  |
| `connect.catch_up` | ms | 26.44 | 25.45 – 37.44 | 36.86 | 37.09 | 34.84 – 56.18 | 15 |  |
| `connect.total` | ms | 40.33 | 38.47 – 75.72 | 50.54 | 50.75 | 46.21 – 97.29 | 15 |  |
| `reconnect.ws_open` | ms | 2.43 | 2.12 – 4.16 | 6.75 | 6.92 | 2.31 – 8.65 | 30 |  |
| `reconnect.plk2_handshake` | ms | 1.92 | 1.82 – 2.15 | 4.71 | 5.76 | 2.62 – 9.61 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 9.94 | 6.74 – 16.27 | 18.85 | 22.35 | 8.28 – 34.24 | 30 |  |
| `reconnect.catch_up` | ms | 0.69 | 0.49 – 1.1 | 1.48 | 1.49 | 0.71 – 3.28 | 30 |  |
| `reconnect.total` | ms | 15.22 | 11.19 – 25.81 | 33.81 | 37.62 | 13.73 – 46.74 | 30 |  |
| `read.idle` | ms | 9.38 | 7 – 9.64 | 43.21 | 77.96 | 67.02 – 119.72 | 900 |  |
| `read.under_download` | ms | 15.69 | 12.77 – 18.35 | 39.02 | 103.68 | 84.6 – 138.33 | 900 | load_MBps 30.89 · p99_over_idle 1.26 |
| `read.under_upload` | ms | 110.72 | 77.52 – 113.08 | 203.53 | 268.61 | 239.01 – 328.29 | 900 | load_MBps 21.4 · p99_over_idle 3.57 |
| `command.idle` | ms | 8.05 | 5.93 – 8.41 | 28.86 | 98.96 | 94.71 – 128.66 | 900 |  |
| `command.under_download` | ms | 14.42 | 14.07 – 16.51 | 47.67 | 127.04 | 48.36 – 273.94 | 900 | load_MBps 33.82 · p99_over_idle 1.28 |
| `command.under_upload` | ms | 88.45 | 78.08 – 114.46 | 209.62 | 355.1 | 200.32 – 363.66 | 900 | load_MBps 27.87 · p99_over_idle 2.76 |
| `bulk.download` | MB/s | 29.65 | 18.43 – 36.82 | 35.59 | 36.59 | 25.53 – 38.78 | 15 | hub_cpu_ms_per_mib 27.2 · fragment 0 |
| `bulk.upload` | MB/s | 27.2 | 21.24 – 31.18 | 29.4 | 29.44 | 22.62 – 32.74 | 15 | hub_cpu_ms_per_mib 29.4 · fragment 0 |
| `streams.open.hub_memory_each` | KiB | 721 | 710 – 724 | – | – | – | 150 | hub_mib_before 171.2 · hub_mib_open 205.9 |
| `streams.open.hub_cpu_each` | ms | 35.8 | 29 – 49 | – | – | – | 150 | wall_ms_each 115.3 |
| `streams.reading.hub_peak_each` | KiB | 2,644 | 2,643 – 2,662 | – | – | – | 150 | hub_mib_peak 300.3 |
| `streams.reading.MBps` | MB/s | 57.17 | 36.93 – 76 | – | – | – | 150 | hub_cpu_ms_per_mib 20 |
| `streams.closed.hub_memory_left` | MiB | 100.3 | 98.7 – 103 | – | – | – | 150 |  |

### 80 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 125.11 | 124.73 – 126.6 | 127.31 | 127.36 | 125.49 – 129.81 | 15 |  |
| `connect.plk2_handshake` | ms | 86.68 | 85.88 – 88.5 | 90.42 | 91.13 | 86.41 – 93.13 | 15 |  |
| `connect.hello_to_welcome` | ms | 93.77 | 92.54 – 97.65 | 99.49 | 100.4 | 93.71 – 103.21 | 15 |  |
| `connect.catch_up` | ms | 156.56 | 149.16 – 163.44 | 168.51 | 169.62 | 168.74 – 196.46 | 15 |  |
| `connect.total` | ms | 460.36 | 453.18 – 475.46 | 487.37 | 487.82 | 471.77 – 503.98 | 15 |  |
| `reconnect.ws_open` | ms | 125.43 | 124.07 – 126.56 | 139.06 | 145.02 | 135.79 – 172.13 | 30 |  |
| `reconnect.plk2_handshake` | ms | 86.11 | 85.57 – 86.7 | 105.29 | 116.12 | 91.66 – 116.74 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 97.33 | 92.3 – 97.71 | 109.28 | 110.38 | 94.88 – 128.77 | 30 |  |
| `reconnect.catch_up` | ms | 0.84 | 0.78 – 0.85 | 1.4 | 1.43 | 0.89 – 3.75 | 30 |  |
| `reconnect.total` | ms | 311.7 | 303.66 – 312.22 | 358.25 | 364 | 319.64 – 391.47 | 30 |  |
| `read.idle` | ms | 89.82 | 88.16 – 91.76 | 97.03 | 116.51 | 97.68 – 216.6 | 900 |  |
| `read.under_download` | ms | 391.95 | 389.41 – 418.58 | 510.99 | 547.69 | 530.51 – 696.58 | 900 | load_MBps 1.04 · p99_over_idle 4.7 |
| `read.under_upload` | ms | 2,956.83 | 2,838.57 – 3,095.09 | 3,237.62 | 3,287.05 | 3,097.5 – 3,456.61 | 900 | load_MBps 0.98 · p99_over_idle 28.21 |
| `command.idle` | ms | 89.02 | 88.13 – 92.79 | 125.41 | 170.47 | 107.6 – 177.91 | 900 |  |
| `command.under_download` | ms | 359.55 | 342.58 – 362.57 | 491.25 | 530.36 | 472.24 – 538.86 | 900 | load_MBps 1.09 · p99_over_idle 3.11 |
| `command.under_upload` | ms | 2,912.7 | 2,866.11 – 2,981.71 | 3,119.4 | 3,163.3 | 3,103.6 – 3,218.13 | 900 | load_MBps 0.99 · p99_over_idle 18.88 |
| `bulk.download` | MB/s | 1.1 | 1.07 – 1.1 | 1.11 | 1.11 | 1.11 – 1.12 | 15 | hub_cpu_ms_per_mib 40.8 · fragment 0 |
| `bulk.upload` | MB/s | 0.98 | 0.97 – 0.99 | 0.99 | 0.99 | 0.99 – 0.99 | 15 | hub_cpu_ms_per_mib 48.4 · fragment 0 |

### 250 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 381.05 | 379.39 – 382.09 | 386.96 | 387.59 | 380.94 – 398.5 | 15 |  |
| `connect.plk2_handshake` | ms | 256.86 | 254.28 – 257.32 | 262.06 | 263.45 | 258.93 – 349.24 | 15 |  |
| `connect.hello_to_welcome` | ms | 267.16 | 262.52 – 278.89 | 269.15 | 269.34 | 263.59 – 294.9 | 15 |  |
| `connect.catch_up` | ms | 412.66 | 400.43 – 423.56 | 419.99 | 420.44 | 406.69 – 468.72 | 15 |  |
| `connect.total` | ms | 1,323.87 | 1,295.66 – 1,351.3 | 1,327.19 | 1,327.59 | 1,310.63 – 1,495.35 | 15 |  |
| `reconnect.ws_open` | ms | 380.06 | 378.85 – 383.76 | 383.81 | 384.78 | 380.87 – 393.16 | 30 |  |
| `reconnect.plk2_handshake` | ms | 257.99 | 255.99 – 261.22 | 275.85 | 276.62 | 271.91 – 287.66 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 269.91 | 264 – 279.61 | 311.01 | 321.71 | 319.12 – 331.64 | 30 |  |
| `reconnect.catch_up` | ms | 0.91 | 0.75 – 0.97 | 2.55 | 2.94 | 1.32 – 6.19 | 30 |  |
| `reconnect.total` | ms | 909.59 | 899.31 – 929.02 | 962.41 | 968.85 | 964.45 – 979.45 | 30 |  |
| `read.idle` | ms | 258.92 | 258.55 – 260.76 | 281.52 | 319.44 | 278.93 – 382.44 | 900 |  |
| `read.under_download` | ms | 1,307.47 | 1,282.33 – 1,359.65 | 1,648.47 | 1,697.76 | 1,667.68 – 1,777.84 | 900 | load_MBps 0.36 · p99_over_idle 5.57 |
| `read.under_upload` | ms | 8,618.6 | 8,599.63 – 8,633.87 | 9,270.51 | 9,350.52 | 9,315.06 – 9,423.81 | 900 | load_MBps 0.33 · p99_over_idle 29.16 |
| `command.idle` | ms | 260.45 | 258.53 – 260.72 | 289.32 | 361.61 | 332.42 – 419.83 | 900 |  |
| `command.under_download` | ms | 1,009.45 | 1,001.34 – 1,019.9 | 1,377.14 | 1,489.33 | 1,479.96 – 1,512.02 | 900 | load_MBps 0.37 · p99_over_idle 4.18 |
| `command.under_upload` | ms | 8,850.21 | 8,690.85 – 8,862.06 | 9,374.45 | 9,446.34 | 9,355.7 – 9,469.01 | 900 | load_MBps 0.33 · p99_over_idle 26.12 |
| `bulk.download` | MB/s | 0.38 | 0.37 – 0.38 | 0.38 | 0.38 | 0.38 – 0.38 | 15 | hub_cpu_ms_per_mib 60.2 · fragment 0 |
| `bulk.upload` | MB/s | 0.34 | 0.33 – 0.34 | 0.34 | 0.34 | 0.33 – 0.34 | 15 | hub_cpu_ms_per_mib 59 · fragment 0 |

## No relay

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 4.55 | 2.78 – 15.66 | 20.09 | 20.72 | 3.51 – 49.47 | 15 |  |
| `connect.plk2_handshake` | ms | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `connect.hello_to_welcome` | ms | 6.26 | 2.71 – 10.2 | 9.69 | 10.28 | 4.03 – 12.59 | 15 |  |
| `connect.catch_up` | ms | 25.56 | 24.63 – 27.51 | 26.93 | 27.15 | 26.83 – 32.53 | 15 |  |
| `connect.total` | ms | 37.09 | 29.92 – 43.21 | 57.75 | 58.71 | 33.67 – 92.16 | 15 |  |
| `reconnect.ws_open` | ms | 2.88 | 2.26 – 3.25 | 4.3 | 4.83 | 2.97 – 5.01 | 30 |  |
| `reconnect.plk2_handshake` | ms | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 3 | 2.13 – 3.26 | 5.29 | 5.79 | 3.04 – 5.79 | 30 |  |
| `reconnect.catch_up` | ms | 0.67 | 0.41 – 0.77 | 1.05 | 1.05 | 0.8 – 4.06 | 30 |  |
| `reconnect.total` | ms | 6.69 | 5.17 – 7.42 | 9.68 | 10.03 | 6.17 – 12.16 | 30 |  |
| `read.idle` | ms | 5.65 | 5.38 – 7.98 | 11.46 | 69.18 | 37.5 – 84.61 | 900 |  |
| `read.under_download` | ms | 13.74 | 11.63 – 23.43 | 50.41 | 80.26 | 77.72 – 89.9 | 900 | load_MBps 208.76 · p99_over_idle 1.3 |
| `read.under_upload` | ms | 17.54 | 16.24 – 39.5 | 66.06 | 114.06 | 67.01 – 212.32 | 900 | load_MBps 126.02 · p99_over_idle 1.79 |
| `command.idle` | ms | 5.38 | 4.95 – 7.3 | 16.05 | 34.12 | 27.29 – 53.41 | 900 |  |
| `command.under_download` | ms | 11.02 | 10.67 – 20.21 | 36.21 | 71.06 | 41.09 – 92.15 | 900 | load_MBps 233.79 · p99_over_idle 1.73 |
| `command.under_upload` | ms | 72.75 | 69.42 – 83.71 | 136.25 | 194.93 | 163.12 – 233.43 | 900 | load_MBps 130.89 · p99_over_idle 4.78 |
| `bulk.download` | MB/s | 213.01 | 137.94 – 223.48 | 243.17 | 244.66 | 175.32 – 261.66 | 15 | hub_cpu_ms_per_mib 4 · fragment 0 |
| `bulk.upload` | MB/s | 130.49 | 101.23 – 132.05 | 139.7 | 141.18 | 105.53 – 148.1 | 15 | hub_cpu_ms_per_mib 7.6 · fragment 0 |
| `streams.open.hub_memory_each` | KiB | 245 | 233 – 247 | – | – | – | 150 | hub_mib_before 169.6 · hub_mib_open 181.7 |
| `streams.open.hub_cpu_each` | ms | 30 | 22.6 – 32.8 | – | – | – | 150 | wall_ms_each 114.6 |
| `streams.reading.hub_peak_each` | KiB | 1,393 | 1,392 – 1,419 | – | – | – | 150 | hub_mib_peak 237.6 |
| `streams.reading.MBps` | MB/s | 181.98 | 156.18 – 229.58 | – | – | – | 150 | hub_cpu_ms_per_mib 6.2 |
| `streams.closed.hub_memory_left` | MiB | 14.6 | 13.5 – 14.6 | – | – | – | 150 |  |
