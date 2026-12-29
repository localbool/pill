# pill.link end-to-end benchmark

Commit `8d9239d98bf8335de9abe7a1797ce7fe77ca5ef7` · pill-link `e4f3b34c4c6755ac767811ab3768d2167c7fcef8` · 2026-12-29T16:22:06.777Z · full · 8 × AMD EPYC · 15.6 GiB · node v24.23.0

RTT is device to hub and back, half on each leg. What each number means: [README](../README.md).

Each number is the middle one of 3 rounds; a range is the lowest and highest round.

## Cloudflare relay (workerd)

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 3.94 | 2.78 – 4.15 | 4.76 | 4.84 | 4.04 – 6.11 | 15 |  |
| `connect.plk2_handshake` | ms | 0.93 | 0.69 – 1.06 | 1.1 | 1.11 | 0.71 – 1.33 | 15 |  |
| `connect.hello_to_welcome` | ms | 4.98 | 3.54 – 5.24 | 6.62 | 6.72 | 6.33 – 7.37 | 15 |  |
| `connect.catch_up` | ms | 25.02 | 21.44 – 27.21 | 31.44 | 31.87 | 28.38 – 34.88 | 15 |  |
| `connect.total` | ms | 37.1 | 29.29 – 38.41 | 39.96 | 41.15 | 38.28 – 41.19 | 15 |  |
| `reconnect.ws_open` | ms | 3.35 | 2.07 – 3.74 | 3.74 | 3.79 | 2.5 – 4.36 | 30 |  |
| `reconnect.plk2_handshake` | ms | 0.92 | 0.61 – 0.98 | 0.98 | 1 | 0.64 – 1.33 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 3.71 | 2.25 – 3.92 | 3.93 | 3.97 | 2.7 – 5.81 | 30 |  |
| `reconnect.catch_up` | ms | 1.32 | 0.67 – 1.5 | 1.84 | 1.86 | 1.04 – 3.27 | 30 |  |
| `reconnect.total` | ms | 9.65 | 5.68 – 9.9 | 9.97 | 10.11 | 6.82 – 14.41 | 30 |  |
| `read.idle` | ms | 4.92 | 3.11 – 5.12 | 7.97 | 10.35 | 4.23 – 10.68 | 900 |  |
| `read.under_download` | ms | 104.91 | 92.12 – 122.94 | 194.94 | 208.46 | 191.82 – 266.74 | 900 | load_MBps 37.94 · p99_over_idle 25.77 |
| `read.under_upload` | ms | 35.89 | 32.8 – 42.06 | 70.28 | 75.5 | 69.08 – 120.15 | 900 | load_MBps 81.09 · p99_over_idle 11.61 |
| `command.idle` | ms | 4.09 | 2.67 – 5.35 | 7.49 | 9.82 | 4.35 – 12.68 | 900 |  |
| `command.under_download` | ms | 108.89 | 101.21 – 114.25 | 217.88 | 247.36 | 218.28 – 264.64 | 900 | load_MBps 36.69 · p99_over_idle 25.19 |
| `command.under_upload` | ms | 45.24 | 43.51 – 45.72 | 87.53 | 98.49 | 96.48 – 105.51 | 900 | load_MBps 77.05 · p99_over_idle 10.03 |
| `bulk.download` | MB/s | 37.08 | 36.51 – 43.84 | 41.95 | 42.42 | 37.18 – 46.5 | 15 | hub_cpu_ms_per_mib 12.6 · fragment 524,288 |
| `bulk.upload` | MB/s | 73.93 | 65.77 – 94.88 | 84.12 | 84.56 | 67.73 – 98.8 | 15 | hub_cpu_ms_per_mib 14.6 · fragment 524,288 |
| `wire.up.512.ratio` | wire/plain | 1 | 1 – 1 | 1 | 1 | 1 – 1 | 24 | plain_bytes 732 · fragment 524,288 |
| `wire.up.512.encode` | µs | 4.1 | 3.6 – 4.2 | 6 | 9.4 | 7.6 – 11 | 900 |  |
| `wire.up.8192.ratio` | wire/plain | 1 | 1 – 1 | 1 | 1 | 1 – 1 | 24 | plain_bytes 8,697 · fragment 524,288 |
| `wire.up.8192.encode` | µs | 29.5 | 29.1 – 30.2 | 69.3 | 118.8 | 63.9 – 125.4 | 900 |  |
| `wire.up.65536.ratio` | wire/plain | 1 | 1 – 1 | 1 | 1 | 1 – 1 | 24 | plain_bytes 67,448 · fragment 524,288 |
| `wire.up.65536.encode` | µs | 388.8 | 385.8 – 390.5 | 578.5 | 1,180.7 | 723.9 – 1,304.1 | 900 |  |
| `wire.down.catch_up.ratio` | wire/plain | 0.306 | 0.306 – 0.307 | – | – | – | 36 | wire_bytes 244,054 · plain_bytes 796,678 |
| `wire.down.catch_up.decode` | ms | 7.91 | 7.85 – 8.33 | 16.36 | 17.59 | 17 – 19.53 | 90 |  |
| `streams.open.hub_memory_each` | KiB | 732 | 720 – 756 | – | – | – | 150 | hub_mib_before 170.5 · hub_mib_open 206.4 |
| `streams.open.hub_cpu_each` | ms | 15.2 | 14 – 16.4 | – | – | – | 150 | wall_ms_each 93.2 |
| `streams.reading.hub_peak_each` | KiB | 4,205 | 4,097 – 4,216 | – | – | – | 150 | hub_mib_peak 376 |
| `streams.reading.MBps` | MB/s | 39.48 | 39.4 – 44.08 | – | – | – | 150 | hub_cpu_ms_per_mib 15.2 |
| `streams.closed.hub_memory_left` | MiB | 99.8 | 90.1 – 110.1 | – | – | – | 150 |  |

### 80 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 126.1 | 124.19 – 126.12 | 126.65 | 126.7 | 124.96 – 127.89 | 15 |  |
| `connect.plk2_handshake` | ms | 84.27 | 82.7 – 84.49 | 85.33 | 85.45 | 83.21 – 86.29 | 15 |  |
| `connect.hello_to_welcome` | ms | 89.3 | 85.77 – 90.31 | 90.88 | 90.97 | 86.85 – 92.29 | 15 |  |
| `connect.catch_up` | ms | 28.09 | 20.98 – 29.65 | 32.02 | 34.22 | 29.04 – 45.65 | 15 |  |
| `connect.total` | ms | 326.98 | 314.54 – 331.95 | 331.18 | 331.67 | 325.73 – 347.11 | 15 |  |
| `reconnect.ws_open` | ms | 124.37 | 124.2 – 125.75 | 126.18 | 126.3 | 124.63 – 126.31 | 30 |  |
| `reconnect.plk2_handshake` | ms | 83.22 | 82.69 – 83.94 | 84.08 | 84.08 | 83 – 84.9 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 86.49 | 85.69 – 88.25 | 87.47 | 87.7 | 86.6 – 92.59 | 30 |  |
| `reconnect.catch_up` | ms | 1.41 | 1.01 – 1.93 | 1.84 | 1.91 | 1.32 – 6.92 | 30 |  |
| `reconnect.total` | ms | 295.42 | 293.71 – 300.29 | 298.71 | 299.13 | 294.94 – 306.12 | 30 |  |
| `read.idle` | ms | 86.15 | 85.96 – 86.78 | 90.03 | 92.36 | 91.69 – 95.47 | 900 |  |
| `read.under_download` | ms | 142.08 | 142.05 – 144.27 | 213.62 | 237 | 235.51 – 244.87 | 900 | load_MBps 22.47 · p99_over_idle 2.56 |
| `read.under_upload` | ms | 88.06 | 87.22 – 88.39 | 136.64 | 146.77 | 140.8 – 159.8 | 900 | load_MBps 28.49 · p99_over_idle 1.54 |
| `command.idle` | ms | 85.42 | 84.94 – 86.27 | 89.29 | 93.3 | 89.7 – 98.54 | 900 |  |
| `command.under_download` | ms | 141.9 | 141.61 – 145.37 | 202.36 | 226.68 | 220.43 – 230.17 | 900 | load_MBps 22.78 · p99_over_idle 2.43 |
| `command.under_upload` | ms | 88.56 | 86.78 – 88.77 | 133 | 142.96 | 141.87 – 146.92 | 900 | load_MBps 29.23 · p99_over_idle 1.53 |
| `bulk.download` | MB/s | 21.87 | 21.44 – 23.96 | 23.42 | 23.52 | 22.08 – 24.49 | 15 | hub_cpu_ms_per_mib 12.6 · fragment 524,288 |
| `bulk.upload` | MB/s | 27.67 | 25.95 – 29.65 | 28.4 | 28.51 | 28.15 – 29.86 | 15 | hub_cpu_ms_per_mib 14.6 · fragment 524,288 |

### 250 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 381.63 | 380.04 – 381.65 | 383.81 | 384.19 | 380.79 – 385.38 | 15 |  |
| `connect.plk2_handshake` | ms | 257.04 | 255.83 – 257.61 | 257.49 | 257.53 | 256.77 – 262.07 | 15 |  |
| `connect.hello_to_welcome` | ms | 260.14 | 259.1 – 262.77 | 264.41 | 264.66 | 260.81 – 275.58 | 15 |  |
| `connect.catch_up` | ms | 37.66 | 24.28 – 38.14 | 44.84 | 46.19 | 37.31 – 49.02 | 15 |  |
| `connect.total` | ms | 937.38 | 922.68 – 944.18 | 948.33 | 948.96 | 932.34 – 960.71 | 15 |  |
| `reconnect.ws_open` | ms | 380.71 | 380.33 – 382.14 | 381.42 | 381.53 | 380.47 – 384.17 | 30 |  |
| `reconnect.plk2_handshake` | ms | 255.91 | 255.7 – 257.18 | 256.28 | 256.37 | 256.05 – 260.9 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 259.1 | 258.47 – 261.97 | 261.24 | 261.82 | 259.21 – 266.95 | 30 |  |
| `reconnect.catch_up` | ms | 1.55 | 1.44 – 3.16 | 1.87 | 1.89 | 1.64 – 5 | 30 |  |
| `reconnect.total` | ms | 897.56 | 895.25 – 904.9 | 899.76 | 900.56 | 897.24 – 912.94 | 30 |  |
| `read.idle` | ms | 256.24 | 255.71 – 256.68 | 258.78 | 260.96 | 260.86 – 260.99 | 900 |  |
| `read.under_download` | ms | 262.79 | 262.48 – 264.61 | 333.04 | 353.44 | 340.41 – 357.46 | 900 | load_MBps 11.16 · p99_over_idle 1.35 |
| `read.under_upload` | ms | 256.97 | 256.75 – 257.23 | 291.97 | 310.78 | 306.4 – 314.97 | 900 | load_MBps 11.82 · p99_over_idle 1.19 |
| `command.idle` | ms | 256.01 | 255.61 – 256.81 | 258.03 | 261.34 | 259.14 – 263.41 | 900 |  |
| `command.under_download` | ms | 265.79 | 264.38 – 266.5 | 340.41 | 360.42 | 353.04 – 367.04 | 900 | load_MBps 11.03 · p99_over_idle 1.38 |
| `command.under_upload` | ms | 256.4 | 255.47 – 256.9 | 293.8 | 307.47 | 306.63 – 310.87 | 900 | load_MBps 11.82 · p99_over_idle 1.17 |
| `bulk.download` | MB/s | 11.21 | 11.15 – 11.47 | 11.43 | 11.43 | 11.32 – 11.48 | 15 | hub_cpu_ms_per_mib 11 · fragment 524,288 |
| `bulk.upload` | MB/s | 12.09 | 11.96 – 12.14 | 12.16 | 12.17 | 12.06 – 12.2 | 15 | hub_cpu_ms_per_mib 12.4 · fragment 524,288 |

## Self-hosted relay (Rust)

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 1.2 | 0.95 – 1.49 | 1.41 | 1.44 | 1.04 – 1.87 | 15 |  |
| `connect.plk2_handshake` | ms | 1.35 | 0.52 – 1.46 | 1.56 | 1.56 | 1.52 – 2.29 | 15 |  |
| `connect.hello_to_welcome` | ms | 4.02 | 3.21 – 4.24 | 7.13 | 7.49 | 5.86 – 13.88 | 15 |  |
| `connect.catch_up` | ms | 19.81 | 18.29 – 28.76 | 26.47 | 27.36 | 21.84 – 29.56 | 15 |  |
| `connect.total` | ms | 27.88 | 26.89 – 34.78 | 32.36 | 33.36 | 30.84 – 36.23 | 15 |  |
| `reconnect.ws_open` | ms | 1.08 | 0.5 – 1.39 | 1.57 | 1.57 | 0.64 – 1.77 | 30 |  |
| `reconnect.plk2_handshake` | ms | 1.35 | 1.08 – 1.45 | 1.58 | 1.58 | 1.39 – 1.74 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 3.15 | 2.13 – 3.87 | 3.49 | 3.51 | 2.27 – 4.2 | 30 |  |
| `reconnect.catch_up` | ms | 0.28 | 0.16 – 0.47 | 0.46 | 0.49 | 0.21 – 0.55 | 30 |  |
| `reconnect.total` | ms | 5.8 | 4.16 – 6.55 | 6.68 | 7.03 | 4.36 – 7.89 | 30 |  |
| `read.idle` | ms | 3.43 | 2.92 – 4.32 | 4.69 | 6.86 | 5.85 – 11.24 | 900 |  |
| `read.under_download` | ms | 7.66 | 7.63 – 9.09 | 14.47 | 19.02 | 17.41 – 23.31 | 900 | load_MBps 61.17 · p99_over_idle 2.98 |
| `read.under_upload` | ms | 45.14 | 44.65 – 47.66 | 58.85 | 66.08 | 61.63 – 73.01 | 900 | load_MBps 52.11 · p99_over_idle 8.98 |
| `command.idle` | ms | 3.32 | 3.16 – 3.53 | 5.17 | 7.29 | 7.26 – 7.69 | 900 |  |
| `command.under_download` | ms | 8.2 | 7.87 – 9.67 | 14.46 | 19.72 | 16.41 – 20.27 | 900 | load_MBps 63.99 · p99_over_idle 2.72 |
| `command.under_upload` | ms | 43.47 | 41.52 – 59.58 | 59.76 | 69.29 | 65.49 – 132.46 | 900 | load_MBps 56.31 · p99_over_idle 9.54 |
| `bulk.download` | MB/s | 34.88 | 31.6 – 73.07 | 41.13 | 41.48 | 38.04 – 75.07 | 15 | hub_cpu_ms_per_mib 20.2 · fragment 0 |
| `bulk.upload` | MB/s | 38.57 | 27.31 – 60.99 | 40.57 | 40.76 | 35.42 – 63.33 | 15 | hub_cpu_ms_per_mib 18.8 · fragment 0 |
| `streams.open.hub_memory_each` | KiB | 720 | 713 – 748 | – | – | – | 150 | hub_mib_before 170.7 · hub_mib_open 206.2 |
| `streams.open.hub_cpu_each` | ms | 14.2 | 13.2 – 14.6 | – | – | – | 150 | wall_ms_each 72.3 |
| `streams.reading.hub_peak_each` | KiB | 2,662 | 2,548 – 2,721 | – | – | – | 150 | hub_mib_peak 299.6 |
| `streams.reading.MBps` | MB/s | 100.81 | 98.47 – 110.54 | – | – | – | 150 | hub_cpu_ms_per_mib 15.2 |
| `streams.closed.hub_memory_left` | MiB | 100.3 | 95 – 101.9 | – | – | – | 150 |  |

### 80 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 122.58 | 122.46 – 123.15 | 123 | 123.05 | 122.76 – 124.09 | 15 |  |
| `connect.plk2_handshake` | ms | 82.02 | 81.96 – 82.73 | 82.75 | 82.75 | 82.15 – 83.24 | 15 |  |
| `connect.hello_to_welcome` | ms | 86.08 | 86.07 – 87.34 | 86.95 | 86.96 | 86.72 – 87.76 | 15 |  |
| `connect.catch_up` | ms | 143.61 | 138.99 – 145.92 | 145.06 | 145.83 | 144.82 – 148.02 | 15 |  |
| `connect.total` | ms | 435.54 | 429.25 – 439.19 | 436.75 | 436.82 | 435.61 – 440.72 | 15 |  |
| `reconnect.ws_open` | ms | 122.56 | 122.43 – 122.6 | 123.36 | 123.5 | 123.17 – 124.31 | 30 |  |
| `reconnect.plk2_handshake` | ms | 82.65 | 82.55 – 82.7 | 83.26 | 83.4 | 83.1 – 83.68 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 86.43 | 86.14 – 86.82 | 87.02 | 87.16 | 87.1 – 88.97 | 30 |  |
| `reconnect.catch_up` | ms | 0.42 | 0.4 – 0.46 | 0.59 | 0.6 | 0.53 – 0.83 | 30 |  |
| `reconnect.total` | ms | 292.45 | 291.44 – 292.53 | 294.32 | 294.99 | 293.01 – 295.16 | 30 |  |
| `read.idle` | ms | 85.6 | 85.4 – 86.36 | 88.36 | 90.94 | 90.11 – 91.74 | 900 |  |
| `read.under_download` | ms | 383.31 | 372.87 – 384.91 | 493.56 | 507.05 | 497.9 – 514.41 | 900 | load_MBps 1.08 · p99_over_idle 5.53 |
| `read.under_upload` | ms | 2,792.38 | 2,764.68 – 2,833.17 | 3,025.36 | 3,043.91 | 3,022.38 – 3,088.14 | 900 | load_MBps 1.03 · p99_over_idle 33.54 |
| `command.idle` | ms | 85.76 | 84.79 – 86.16 | 89.81 | 97.34 | 87.09 – 99.19 | 900 |  |
| `command.under_download` | ms | 338.67 | 337.16 – 338.72 | 449.5 | 463.76 | 462.34 – 475.98 | 900 | load_MBps 1.15 · p99_over_idle 4.89 |
| `command.under_upload` | ms | 2,799.41 | 2,790.88 – 2,819.08 | 3,018.03 | 3,051.11 | 3,026.75 – 3,082.43 | 900 | load_MBps 1.03 · p99_over_idle 31.09 |
| `bulk.download` | MB/s | 1.15 | 1.15 – 1.16 | 1.16 | 1.16 | 1.15 – 1.16 | 15 | hub_cpu_ms_per_mib 22.2 · fragment 0 |
| `bulk.upload` | MB/s | 1.03 | 1.03 – 1.04 | 1.04 | 1.04 | 1.04 – 1.05 | 15 | hub_cpu_ms_per_mib 23.4 · fragment 0 |

### 250 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 379.22 | 378.56 – 379.51 | 380.61 | 380.84 | 378.64 – 382.42 | 15 |  |
| `connect.plk2_handshake` | ms | 255.53 | 254.72 – 256.16 | 256.78 | 256.84 | 255.74 – 258.19 | 15 |  |
| `connect.hello_to_welcome` | ms | 258.81 | 257.81 – 260.12 | 259.52 | 259.8 | 259.52 – 265.83 | 15 |  |
| `connect.catch_up` | ms | 398.47 | 396.47 – 403.24 | 403.45 | 403.72 | 397.62 – 408.66 | 15 |  |
| `connect.total` | ms | 1,295.01 | 1,288.05 – 1,300.86 | 1,298.25 | 1,298.47 | 1,292.38 – 1,306 | 15 |  |
| `reconnect.ws_open` | ms | 378.55 | 378.09 – 379.22 | 379.05 | 379.11 | 378.76 – 380.12 | 30 |  |
| `reconnect.plk2_handshake` | ms | 255.11 | 254.49 – 255.54 | 255.25 | 255.25 | 254.8 – 257.76 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 258.92 | 258.06 – 261.87 | 259.82 | 260.1 | 258.33 – 265.35 | 30 |  |
| `reconnect.catch_up` | ms | 0.54 | 0.44 – 0.57 | 0.72 | 0.81 | 0.54 – 0.93 | 30 |  |
| `reconnect.total` | ms | 893.07 | 891.14 – 896.88 | 894.16 | 894.17 | 891.75 – 902.36 | 30 |  |
| `read.idle` | ms | 256.92 | 256.31 – 256.99 | 260.01 | 265.82 | 262.84 – 270.17 | 900 |  |
| `read.under_download` | ms | 1,278.85 | 1,276.89 – 1,280.28 | 1,615.15 | 1,655.77 | 1,645.53 – 1,659.61 | 900 | load_MBps 0.37 · p99_over_idle 6.23 |
| `read.under_upload` | ms | 8,552.82 | 8,532.69 – 8,584.37 | 9,146.5 | 9,211.81 | 9,209.54 – 9,273.34 | 900 | load_MBps 0.34 · p99_over_idle 34.65 |
| `command.idle` | ms | 255.55 | 255.44 – 255.97 | 257.91 | 259.77 | 259.76 – 261.47 | 900 |  |
| `command.under_download` | ms | 994.91 | 991.43 – 997.59 | 1,363.89 | 1,463.96 | 1,460.35 – 1,468.56 | 900 | load_MBps 0.38 · p99_over_idle 5.62 |
| `command.under_upload` | ms | 8,522.44 | 8,458.64 – 8,593.21 | 9,167.14 | 9,235.4 | 9,184.96 – 9,299.97 | 900 | load_MBps 0.34 · p99_over_idle 35.36 |
| `bulk.download` | MB/s | 0.38 | 0.38 – 0.38 | 0.38 | 0.38 | 0.38 – 0.38 | 15 | hub_cpu_ms_per_mib 32.8 · fragment 0 |
| `bulk.upload` | MB/s | 0.34 | 0.34 – 0.34 | 0.34 | 0.34 | 0.34 – 0.34 | 15 | hub_cpu_ms_per_mib 30.8 · fragment 0 |

## No relay

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `connect.ws_open` | ms | 6.39 | 3.49 – 8.28 | 7.67 | 7.85 | 6.6 – 8.7 | 15 |  |
| `connect.plk2_handshake` | ms | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `connect.hello_to_welcome` | ms | 2.02 | 1.49 – 2.04 | 2.2 | 2.21 | 1.79 – 4.12 | 15 |  |
| `connect.catch_up` | ms | 19.76 | 17.3 – 21.36 | 22.46 | 22.61 | 20.63 – 23.27 | 15 |  |
| `connect.total` | ms | 25.82 | 25.19 – 27.92 | 31.68 | 31.81 | 28.76 – 35.69 | 15 |  |
| `reconnect.ws_open` | ms | 1.55 | 1.35 – 1.77 | 1.92 | 1.98 | 1.94 – 3.04 | 30 |  |
| `reconnect.plk2_handshake` | ms | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 30 |  |
| `reconnect.hello_to_welcome` | ms | 1.25 | 1.17 – 1.25 | 2.03 | 2.2 | 1.58 – 3.46 | 30 |  |
| `reconnect.catch_up` | ms | 0.37 | 0.37 – 0.38 | 0.56 | 0.61 | 0.53 – 0.86 | 30 |  |
| `reconnect.total` | ms | 3.22 | 2.96 – 3.41 | 4.26 | 4.47 | 4.4 – 5.46 | 30 |  |
| `read.idle` | ms | 2.68 | 2.26 – 3.69 | 3.68 | 5.42 | 3.35 – 9.6 | 900 |  |
| `read.under_download` | ms | 7.32 | 5.46 – 7.9 | 28.74 | 39.55 | 34.67 – 44.69 | 900 | load_MBps 298.05 · p99_over_idle 6.4 |
| `read.under_upload` | ms | 15.26 | 12.75 – 17.5 | 51.03 | 57.6 | 47.47 – 73.68 | 900 | load_MBps 133.4 · p99_over_idle 8.76 |
| `command.idle` | ms | 2.99 | 2.24 – 3.12 | 4.93 | 6.75 | 4.52 – 6.99 | 900 |  |
| `command.under_download` | ms | 6.97 | 4.47 – 7.75 | 22.55 | 29.11 | 23.43 – 33.13 | 900 | load_MBps 277.98 · p99_over_idle 4.74 |
| `command.under_upload` | ms | 68.2 | 57.29 – 79.5 | 103.72 | 118.15 | 98.31 – 150.67 | 900 | load_MBps 140.27 · p99_over_idle 21.75 |
| `bulk.download` | MB/s | 301.38 | 273.36 – 331.08 | 322.75 | 325.17 | 283.6 – 376.36 | 15 | hub_cpu_ms_per_mib 3.2 · fragment 0 |
| `bulk.upload` | MB/s | 132.12 | 123.29 – 149.22 | 139.25 | 140.19 | 126.59 – 166.12 | 15 | hub_cpu_ms_per_mib 6.8 · fragment 0 |
| `streams.open.hub_memory_each` | KiB | 277 | 259 – 281 | – | – | – | 150 | hub_mib_before 169.3 · hub_mib_open 182.8 |
| `streams.open.hub_cpu_each` | ms | 8.8 | 7.8 – 9.8 | – | – | – | 150 | wall_ms_each 64.7 |
| `streams.reading.hub_peak_each` | KiB | 1,419 | 1,386 – 1,424 | – | – | – | 150 | hub_mib_peak 238.5 |
| `streams.reading.MBps` | MB/s | 264.99 | 253.54 – 266.91 | – | – | – | 150 | hub_cpu_ms_per_mib 4 |
| `streams.closed.hub_memory_left` | MiB | 15.3 | 14.3 – 15.9 | – | – | – | 150 |  |
