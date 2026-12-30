# app.pill.link boot benchmark

Commit `8d9239d98bf8335de9abe7a1797ce7fe77ca5ef7` · pill-link `e4f3b34c4c6755ac767811ab3768d2167c7fcef8` · 2026-12-29T16:12:34.620Z · full · 8 × AMD EPYC · 15.6 GiB · node v24.23.0

RTT is device to hub and back, half on each leg. What each number means: [README](../README.md).

Each number is the middle one of 5 rounds; a range is the lowest and highest round.

## Cloudflare relay (workerd)

### 0 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cold.dom_content_loaded` | ms | 156.2 | 153.5 – 173.2 | 170.6 | 171.9 | 164.9 – 217.9 | 15 |  |
| `cold.first_paint` | ms | 322.3 | 308.9 – 390.8 | 360 | 363.9 | 328.6 – 438.3 | 15 |  |
| `cold.blocking_script` | ms | 6.7 | 6.1 – 8.7 | 9.2 | 9.2 | 7.3 – 10.2 | 15 |  |
| `cold.ws_dial` | ms | 190.6 | 187.9 – 215.8 | 208.3 | 210.1 | 199.3 – 265.6 | 15 |  |
| `cold.ws_open` | ms | 194.2 | 191.2 – 219.3 | 211.8 | 213.6 | 202.4 – 271.2 | 15 |  |
| `cold.sync_ready` | ms | 338 | 323.5 – 415.4 | 363.5 | 366.3 | 349.3 – 450.7 | 15 |  |
| `cold.html_bytes` | bytes | 2,977 | 2,977 – 2,977 | 2,977 | 2,977 | 2,977 – 2,977 | 15 |  |
| `cold.boot_bytes` | bytes | 1,188,423 | 1,188,423 – 1,188,446 | 1,188,423 | 1,188,423 | 1,188,423 – 1,188,446 | 15 |  |
| `cold.boot_requests` | requests | 25 | 25 – 25 | 25 | 25 | 25 – 25 | 15 |  |
| `cold.reused_requests` | requests | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `repeat.dom_content_loaded` | ms | 144 | 131 – 186.6 | 157.8 | 159.1 | 144.2 – 201.1 | 15 |  |
| `repeat.first_paint` | ms | 317.2 | 286 – 404.5 | 345.5 | 346.3 | 306.7 – 439.2 | 15 |  |
| `repeat.blocking_script` | ms | 6.4 | 5.4 – 10 | 9.9 | 9.9 | 5.6 – 11.5 | 15 |  |
| `repeat.ws_dial` | ms | 182.8 | 167.4 – 236 | 201 | 202.6 | 182.1 – 248.6 | 15 |  |
| `repeat.ws_open` | ms | 184.5 | 168.8 – 237.9 | 205.3 | 207.1 | 183.6 – 252.8 | 15 |  |
| `repeat.sync_ready` | ms | 318.3 | 287 – 394.1 | 336.8 | 337.2 | 306.3 – 435.1 | 15 |  |
| `repeat.html_bytes` | bytes | 2,386 | 2,386 – 2,386 | 2,386 | 2,386 | 2,386 – 2,386 | 15 |  |
| `repeat.boot_bytes` | bytes | 7,605 | 7,605 – 7,605 | 7,605 | 7,605 | 7,605 – 7,605 | 15 |  |
| `repeat.boot_requests` | requests | 4 | 4 – 4 | 4 | 4 | 4 – 4 | 15 |  |
| `repeat.reused_requests` | requests | 21 | 21 – 21 | 21 | 21 | 21 – 21 | 15 |  |

### 80 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cold.dom_content_loaded` | ms | 484.4 | 479 – 507.5 | 502.2 | 503.4 | 485.3 – 530.4 | 15 |  |
| `cold.first_paint` | ms | 699 | 689.2 – 768.4 | 755.9 | 759.5 | 736.2 – 794.7 | 15 |  |
| `cold.blocking_script` | ms | 87.5 | 86.8 – 103.3 | 91.5 | 91.9 | 88.5 – 104.4 | 15 |  |
| `cold.ws_dial` | ms | 673.4 | 666.4 – 704.8 | 702.4 | 704.9 | 672.5 – 729.2 | 15 |  |
| `cold.ws_open` | ms | 718.6 | 711.1 – 750.7 | 749.1 | 751.8 | 717.4 – 775.8 | 15 |  |
| `cold.sync_ready` | ms | 928.8 | 913.7 – 966.8 | 964 | 966.8 | 925.2 – 981.9 | 15 |  |
| `cold.html_bytes` | bytes | 2,977 | 2,977 – 2,977 | 2,977 | 2,977 | 2,977 – 2,977 | 15 |  |
| `cold.boot_bytes` | bytes | 1,188,423 | 1,188,423 – 1,188,423 | 1,188,444 | 1,188,446 | 1,188,423 – 1,188,446 | 15 |  |
| `cold.boot_requests` | requests | 25 | 25 – 25 | 25 | 25 | 25 – 25 | 15 |  |
| `cold.reused_requests` | requests | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `repeat.dom_content_loaded` | ms | 259 | 243.4 – 293.8 | 280 | 281.9 | 244.8 – 304.1 | 15 |  |
| `repeat.first_paint` | ms | 424.2 | 395.1 – 521.5 | 450.9 | 453.3 | 396.4 – 529.1 | 15 |  |
| `repeat.blocking_script` | ms | 84.1 | 82.9 – 84.6 | 85 | 85.1 | 83.8 – 87.2 | 15 |  |
| `repeat.ws_dial` | ms | 375.1 | 357.5 – 434.7 | 404.4 | 407 | 366.6 – 436.5 | 15 |  |
| `repeat.ws_open` | ms | 420.8 | 406.7 – 483.4 | 449.3 | 451.8 | 412.9 – 484.3 | 15 |  |
| `repeat.sync_ready` | ms | 602.9 | 583.2 – 668.8 | 631.5 | 634.1 | 592.2 – 671 | 15 |  |
| `repeat.html_bytes` | bytes | 2,363 | 2,363 – 2,363 | 2,363 | 2,363 | 2,363 – 2,363 | 15 |  |
| `repeat.boot_bytes` | bytes | 7,582 | 7,582 – 7,582 | 7,582 | 7,582 | 7,582 – 7,605 | 15 |  |
| `repeat.boot_requests` | requests | 4 | 4 – 4 | 4 | 4 | 4 – 4 | 15 |  |
| `repeat.reused_requests` | requests | 21 | 21 – 21 | 21 | 21 | 21 – 21 | 15 |  |

### 250 ms

| Metric | Unit | p50 | p50 range | p95 | p99 | p99 range | n | Notes |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `cold.dom_content_loaded` | ms | 1,176.2 | 1,162.6 – 1,208 | 1,183.2 | 1,185 | 1,171.9 – 1,230.1 | 15 |  |
| `cold.first_paint` | ms | 1,572.5 | 1,550.1 – 1,655.3 | 1,623 | 1,625 | 1,573.1 – 1,658 | 15 |  |
| `cold.blocking_script` | ms | 259 | 256.9 – 262.2 | 263.3 | 263.8 | 258.3 – 274.1 | 15 |  |
| `cold.ws_dial` | ms | 1,707.3 | 1,692.9 – 1,747.3 | 1,713.5 | 1,714 | 1,709.5 – 1,776 | 15 |  |
| `cold.ws_open` | ms | 1,836.5 | 1,822.7 – 1,877.3 | 1,843.3 | 1,843.8 | 1,839.1 – 1,907.9 | 15 |  |
| `cold.sync_ready` | ms | 2,384 | 2,363.9 – 2,453.1 | 2,396.9 | 2,398.1 | 2,381.1 – 2,469.4 | 15 |  |
| `cold.html_bytes` | bytes | 2,977 | 2,977 – 2,977 | 2,977 | 2,977 | 2,977 – 2,977 | 15 |  |
| `cold.boot_bytes` | bytes | 1,188,446 | 1,188,423 – 1,188,446 | 1,188,446 | 1,188,446 | 1,188,423 – 1,188,468 | 15 |  |
| `cold.boot_requests` | requests | 25 | 25 – 25 | 25 | 25 | 25 – 25 | 15 |  |
| `cold.reused_requests` | requests | 0 | 0 – 0 | 0 | 0 | 0 – 0 | 15 |  |
| `repeat.dom_content_loaded` | ms | 590.3 | 583.6 – 637.7 | 620.5 | 622.2 | 590.1 – 649.1 | 15 |  |
| `repeat.first_paint` | ms | 760.9 | 729.9 – 897.6 | 828.1 | 830.1 | 740.1 – 908.8 | 15 |  |
| `repeat.blocking_script` | ms | 253.6 | 253.4 – 255.3 | 254 | 254.1 | 253.6 – 258.2 | 15 |  |
| `repeat.ws_dial` | ms | 881.9 | 869.6 – 944.7 | 921.4 | 925 | 878.5 – 968.3 | 15 |  |
| `repeat.ws_open` | ms | 1,012.2 | 999.3 – 1,076.2 | 1,052.6 | 1,056.2 | 1,008 – 1,101.5 | 15 |  |
| `repeat.sync_ready` | ms | 1,532.8 | 1,521 – 1,606.6 | 1,579.4 | 1,583.6 | 1,528.8 – 1,634.6 | 15 |  |
| `repeat.html_bytes` | bytes | 2,363 | 2,363 – 2,386 | 2,363 | 2,363 | 2,363 – 2,386 | 15 |  |
| `repeat.boot_bytes` | bytes | 7,582 | 7,582 – 7,605 | 7,603 | 7,605 | 7,582 – 7,605 | 15 |  |
| `repeat.boot_requests` | requests | 4 | 4 – 4 | 4 | 4 | 4 – 4 | 15 |  |
| `repeat.reused_requests` | requests | 21 | 21 – 21 | 21 | 21 | 21 – 21 | 15 |  |
