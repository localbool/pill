# app.pill.link boot benchmark

Commit `8d9239d98bf8335de9abe7a1797ce7fe77ca5ef7` · pill-link `e4f3b34c4c6755ac767811ab3768d2167c7fcef8` · 2026-12-29T16:31:39.287Z · full · 8 × AMD EPYC · 15.6 GiB · node v24.23.0

RTT is device to hub and back, half on each leg. What each number means: [README](../README.md).

Each number is the middle one of 5 rounds; a range is the lowest and highest round.

## Cloudflare relay (workerd)

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cold.dom_content_loaded` | ms | 253.2 | 222.3 – 338.7 | 258.7 | 259.2 | 241.2 – 363.9 | 15 |  |
| `cold.first_paint` | ms | 513.3 | 472.1 – 731.1 | 531.1 | 532.7 | 498.3 – 734 | 15 |  |
| `cold.blocking_script` | ms | 10.5 | 9.5 – 13.4 | 12.8 | 13.1 | 10.5 – 24.9 | 15 |  |
| `cold.ws_dial` | ms | 308.6 | 280.1 – 455.8 | 314.6 | 315.2 | 292.6 – 485.4 | 15 |  |
| `cold.ws_open` | ms | 314.2 | 286.2 – 464.5 | 321 | 321.6 | 299 – 524.2 | 15 |  |
| `cold.sync_ready` | ms | 536.7 | 483.8 – 758.3 | 552.1 | 553.4 | 524 – 770.9 | 15 |  |
| `cold.html_bytes` | bytes | 2,977 | 2,977 – 2,977 | 2,977 | 2,977 | 2,977 – 2,977 | 15 |  |
| `cold.boot_bytes` | bytes | 1,188,423 | 1,188,423 – 1,188,446 | 1,188,444 | 1,188,446 | 1,188,423 – 1,188,446 | 15 |  |
| `cold.boot_requests` | requests | 25 | 25 – 25 | 25 | 25 | 25 – 25 | 15 |  |
| `cold.reused_requests` | requests | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `repeat.dom_content_loaded` | ms | 238.7 | 209.2 – 304.6 | 244.7 | 245.3 | 220.4 – 364.9 | 15 |  |
| `repeat.first_paint` | ms | 575.5 | 484.9 – 745.3 | 698.8 | 709.7 | 498.9 – 838.4 | 15 |  |
| `repeat.blocking_script` | ms | 9.4 | 8.5 – 10.1 | 10.9 | 11 | 10.2 – 11.8 | 15 |  |
| `repeat.ws_dial` | ms | 301.4 | 266.3 – 375.9 | 309.4 | 309.6 | 282.3 – 455 | 15 |  |
| `repeat.ws_open` | ms | 306.6 | 270.6 – 382.5 | 314.5 | 314.8 | 286.5 – 463.1 | 15 |  |
| `repeat.sync_ready` | ms | 572.8 | 478.3 – 729.8 | 697.1 | 708.2 | 495.5 – 840.1 | 15 |  |
| `repeat.html_bytes` | bytes | 2,386 | 2,363 – 2,386 | 2,386 | 2,386 | 2,386 – 2,386 | 15 |  |
| `repeat.boot_bytes` | bytes | 7,605 | 7,582 – 7,605 | 7,605 | 7,605 | 7,605 – 7,605 | 15 |  |
| `repeat.boot_requests` | requests | 4 | 4 – 4 | 4 | 4 | 4 – 4 | 15 |  |
| `repeat.reused_requests` | requests | 21 | 21 – 21 | 21 | 21 | 21 – 21 | 15 |  |

### 80 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cold.dom_content_loaded` | ms | 576.1 | 560.7 – 593.5 | 596.2 | 598 | 569.2 – 731.3 | 15 |  |
| `cold.first_paint` | ms | 891.6 | 870.6 – 930.9 | 919.6 | 920.5 | 873.7 – 1,051.2 | 15 |  |
| `cold.blocking_script` | ms | 92.8 | 90.7 – 98 | 94.9 | 95.1 | 91.4 – 138.1 | 15 |  |
| `cold.ws_dial` | ms | 791.4 | 771.9 – 798.7 | 810.8 | 812.3 | 773.4 – 949.1 | 15 |  |
| `cold.ws_open` | ms | 839.7 | 819.2 – 849.3 | 860.4 | 861.8 | 821.4 – 995.5 | 15 |  |
| `cold.sync_ready` | ms | 1,071.9 | 1,049.2 – 1,118.4 | 1,146.9 | 1,149.4 | 1,081.6 – 1,226.4 | 15 |  |
| `cold.html_bytes` | bytes | 2,977 | 2,977 – 2,977 | 2,977 | 2,977 | 2,977 – 2,977 | 15 |  |
| `cold.boot_bytes` | bytes | 1,188,446 | 1,188,423 – 1,188,446 | 1,188,446 | 1,188,446 | 1,188,446 – 1,188,446 | 15 |  |
| `cold.boot_requests` | requests | 25 | 25 – 25 | 25 | 25 | 25 – 25 | 15 |  |
| `cold.reused_requests` | requests | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `repeat.dom_content_loaded` | ms | 328.7 | 325 – 332 | 341.9 | 342.9 | 336.6 – 397.6 | 15 |  |
| `repeat.first_paint` | ms | 625.2 | 589.2 – 713.8 | 715.1 | 715.2 | 628.8 – 816.7 | 15 |  |
| `repeat.blocking_script` | ms | 85.6 | 85 – 86.4 | 86.1 | 86.2 | 85.8 – 88 | 15 |  |
| `repeat.ws_dial` | ms | 466.4 | 460.2 – 485.2 | 488.9 | 489.3 | 480.1 – 570.2 | 15 |  |
| `repeat.ws_open` | ms | 513.9 | 507.8 – 537.3 | 551.7 | 553 | 535.6 – 623.6 | 15 |  |
| `repeat.sync_ready` | ms | 746.1 | 703.1 – 748.9 | 797.7 | 802.2 | 748.2 – 905.7 | 15 |  |
| `repeat.html_bytes` | bytes | 2,363 | 2,363 – 2,363 | 2,363 | 2,363 | 2,363 – 2,386 | 15 |  |
| `repeat.boot_bytes` | bytes | 7,582 | 7,582 – 7,605 | 7,582 | 7,582 | 7,582 – 7,605 | 15 |  |
| `repeat.boot_requests` | requests | 4 | 4 – 4 | 4 | 4 | 4 – 4 | 15 |  |
| `repeat.reused_requests` | requests | 21 | 21 – 21 | 21 | 21 | 21 – 21 | 15 |  |

### 250 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cold.dom_content_loaded` | ms | 1,268.1 | 1,257.2 – 1,369.9 | 1,279 | 1,281 | 1,275.9 – 1,535.2 | 15 |  |
| `cold.first_paint` | ms | 1,791.9 | 1,760 – 1,860.7 | 1,804.4 | 1,804.9 | 1,794.6 – 2,014.3 | 15 |  |
| `cold.blocking_script` | ms | 265.2 | 261.5 – 286.7 | 265.9 | 266 | 264.9 – 378.1 | 15 |  |
| `cold.ws_dial` | ms | 1,822.9 | 1,812.1 – 1,936.7 | 1,864.3 | 1,869 | 1,827.5 – 2,082.4 | 15 |  |
| `cold.ws_open` | ms | 1,962 | 1,946.7 – 2,069.3 | 1,995.6 | 1,999.9 | 1,960.6 – 2,215.9 | 15 |  |
| `cold.sync_ready` | ms | 2,581.1 | 2,530.3 – 2,649.1 | 2,651.4 | 2,658.4 | 2,541.5 – 2,801 | 15 |  |
| `cold.html_bytes` | bytes | 2,977 | 2,977 – 2,977 | 2,977 | 2,977 | 2,977 – 2,977 | 15 |  |
| `cold.boot_bytes` | bytes | 1,188,446 | 1,188,423 – 1,188,446 | 1,188,446 | 1,188,446 | 1,188,446 – 1,188,469 | 15 |  |
| `cold.boot_requests` | requests | 25 | 25 – 25 | 25 | 25 | 25 – 25 | 15 |  |
| `cold.reused_requests` | requests | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `repeat.dom_content_loaded` | ms | 654.2 | 647.6 – 682.4 | 809.9 | 821.2 | 663.7 – 832.6 | 15 |  |
| `repeat.first_paint` | ms | 951.8 | 901.6 – 1,129.8 | 1,123.4 | 1,138.6 | 984.1 – 1,219.1 | 15 |  |
| `repeat.blocking_script` | ms | 256.5 | 256 – 259.7 | 260 | 260.3 | 256 – 299.3 | 15 |  |
| `repeat.ws_dial` | ms | 972.9 | 959.7 – 1,034.8 | 1,121.3 | 1,134.2 | 994.3 – 1,187.9 | 15 |  |
| `repeat.ws_open` | ms | 1,117 | 1,091.1 – 1,169.7 | 1,254.4 | 1,267.2 | 1,127.6 – 1,322.3 | 15 |  |
| `repeat.sync_ready` | ms | 1,660.3 | 1,628.5 – 1,713.3 | 1,799.5 | 1,811.8 | 1,694.7 – 1,872.5 | 15 |  |
| `repeat.html_bytes` | bytes | 2,363 | 2,363 – 2,363 | 2,384 | 2,386 | 2,363 – 2,386 | 15 |  |
| `repeat.boot_bytes` | bytes | 7,605 | 7,582 – 7,605 | 7,605 | 7,605 | 7,605 – 7,605 | 15 |  |
| `repeat.boot_requests` | requests | 4 | 4 – 4 | 4 | 4 | 4 – 4 | 15 |  |
| `repeat.reused_requests` | requests | 21 | 21 – 21 | 21 | 21 | 21 – 21 | 15 |  |
