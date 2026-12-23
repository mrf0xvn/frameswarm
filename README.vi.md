<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="frameswarm" width="400">
  </picture>
</p>

<p align="center">
  <strong>Biến trang canvas và WebGL thành file MP4,<br>nhanh gấp 20 đến 30 lần so với chụp màn hình từng frame.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/gi%E1%BA%A5y%20ph%C3%A9p-AGPL--3.0-b45309" alt="Giấy phép: AGPL-3.0"></a>
  <img src="https://img.shields.io/badge/node-t%E1%BB%AB%2020.11-1f6feb" alt="Node từ 20.11">
  <img src="https://img.shields.io/badge/g%C3%B3i%20npm%20ph%E1%BB%A5%20thu%E1%BB%99c-0-0f766e" alt="Không phụ thuộc gói npm nào">
</p>

<p align="center">
  <a href="#tốc-độ">Tốc độ</a> ·
  <a href="#bắt-đầu-nhanh">Bắt đầu nhanh</a> ·
  <a href="#dùng-được-với">Dùng được với</a> ·
  <a href="docs/README.md">Tài liệu (tiếng Anh)</a> ·
  <a href="README.md">English</a>
</p>

https://github.com/user-attachments/assets/b972c09b-81f6-4c72-81db-84ddbdd7a4f1

<p align="center">
  <sub>Phim này là một <a href="examples/film">trang web</a>. frameswarm render 40 giây phim, có cả âm thanh, trong 6,8 giây trên RTX 3070. <a href="bench/screenshot-loop.js">Script chụp màn hình từng frame</a> mất 131 giây.<br>GitHub chỉ phát video đến 10 MB, nên bản này bị nén mạnh hơn bản gốc. Video tự tắt tiếng lúc bắt đầu.</sub>
</p>

frameswarm dành cho người làm video bằng code: cảnh three.js, shader, animation trên canvas 2D. Bạn viết một trang web vẽ lên canvas, frameswarm biến nó thành file MP4. Nó mở trang đó trong nhiều trình duyệt Chrome chạy ngầm cùng lúc. Mỗi trình duyệt vẽ một đoạn video và mã hoá luôn trên card đồ hoạ.

Chỉ nội dung trên canvas được ghi lại. Với trang làm bằng HTML và CSS, hãy dùng [công cụ khác](#công-cụ-khác).

- **Nhanh gấp 20 đến 30 lần so với script chụp màn hình từng frame** chỉ dùng một trình duyệt, [đo trên máy của tôi](#tốc-độ). Mỗi frame đi thẳng từ canvas vào bộ mã hoá phần cứng và chỉ được mã hoá một lần.
- **Chỗ nối không bị nhảy hình.** Trang có đồng hồ riêng, chạy theo thời gian của video. `performance.now()`, `Date`, `requestAnimationFrame` và `Math.random()` trả về cùng giá trị ở mọi trình duyệt.
- **Tự kiểm tra kết quả.** frameswarm giải mã vài frame của file đã xong, mặc định mỗi trình duyệt một frame, rồi so với trang. Nếu có frame không khớp, lệnh báo lỗi và chỉ rõ frame nào, vị trí nào.
- **Một trình duyệt sập không làm hỏng lần render.** Nếu một trình duyệt hay driver đồ hoạ sập giữa chừng, trình duyệt mới sẽ vẽ các frame còn thiếu.
- **Không phụ thuộc gói npm nào.** Dùng luôn Chrome hoặc Edge có sẵn trên máy, không cần Electron hay native addon.

## Tốc độ

Số giây để render một phút video 1920x1080, 30 fps, tính cả lúc khởi động trình duyệt. Càng ngắn càng tốt.

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/benchmark-vi-dark.svg">
    <img src="docs/assets/benchmark-vi-light.svg" alt="Cảnh nhẹ: frameswarm 5,9 giây, seek2mp4 4,5 giây, chụp từng frame 171 giây. Cảnh nặng: frameswarm 7,4 giây, seek2mp4 7,3 giây, chụp từng frame 199 giây. Cảnh có phụ đề: frameswarm 7,3 giây, seek2mp4 37,8 giây, chụp từng frame 222 giây." width="640">
  </picture>
</p>

[seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) là công cụ nhanh nhất tôi tìm được cho loại trang này, ngoài frameswarm. Nó nhanh hơn khi mọi thứ đều vẽ bằng WebGL, vì có native module gọi thẳng bộ mã hoá của NVIDIA. frameswarm nhanh hơn khi cảnh dùng thêm canvas 2D, ví dụ để vẽ khuôn mặt, phụ đề hay đồng hồ đo, vì nó tránh được một bước chậm của Chrome. "Chụp từng frame" là kiểu script tự viết thường gặp: một trình duyệt, mỗi frame chụp màn hình một lần rồi đưa vào ffmpeg.

Trung vị của ba lần chạy với cài đặt mặc định của từng công cụ, trên RTX 3070 và Xeon 22 nhân, Windows 10, Chrome 159. Máy ít nhân hơn thì frameswarm mở ít trình duyệt hơn. [Trang số liệu đo](docs/benchmarks.md) (tiếng Anh) nói về các trang đo, cài đặt khác và chất lượng hình.

### Một phim hoàn chỉnh

Phim hoạt hình ngắn làm bằng three.js: dài 2 phút 15 giây, 1080x1920, có âm thanh. frameswarm render 4.042 frame của phim trong 13,3 giây. Script chụp màn hình tôi dùng cho phim này trước đây mất hơn bốn phút.

<table>
  <tr>
    <td width="50%">

https://github.com/user-attachments/assets/ec16cd20-f4e0-4c16-b9d0-c2346f946032

</td>
    <td width="50%">

https://github.com/user-attachments/assets/37a05c2a-4675-4c33-b22f-a54d489e18a9

</td>
  </tr>
  <tr>
    <td align="center">Cả phim, nén lại cho vừa 10 MB</td>
    <td align="center">Mười hai giây trong phim, đúng nguyên bản frameswarm ghi ra</td>
  </tr>
</table>

## Bắt đầu nhanh

Bạn cần Node 20.11 trở lên, và Chrome hoặc Edge. Trên Linux cần thêm ffmpeg.

Lưu đoạn này thành `scene.html`:

```html
<!doctype html>
<canvas width="1920" height="1080"></canvas>
<script>
  const context = document.querySelector('canvas').getContext('2d');

  window.duration = 5;
  window.seek = (seconds) => {
    context.fillStyle = '#0b1020';
    context.fillRect(0, 0, 1920, 1080);
    context.fillStyle = '#ffb224';
    for (let i = 1; i <= 40; i++) {
      const angle = seconds + i / 4;
      context.fillRect(940 + 12 * i * Math.cos(angle), 520 + 12 * i * Math.sin(angle), 40, 40);
    }
  };
</script>
```

Rồi render:

```sh
npx frameswarm scene.html -o video.mp4
```

```text
C:\films\video.mp4
150 frames, 1920x1080 at 30 fps, 0.8 MB, 1.2 Mbit/s
2.2 s with 2 browsers (1.1 s to start), 67 fps, 2.24x real time, h264 in the browser, direct
2 frames compared with the page: 56.3 dB on average, lowest 55.3 dB (frame 120), colours within 0.51 of 255
```

Dòng cuối cho biết các frame trong file giống trang đến mức nào. Từ 40 dB trở lên thì mắt khó nhận ra khác biệt.

<img src="docs/assets/quick-start.webp" alt="Xoắn ốc gồm các ô vuông màu cam trên nền xanh đậm" width="320">

frameswarm gọi `window.seek` cho từng frame, kèm thời gian tính bằng giây. Vì nhiều trình duyệt cùng vẽ các đoạn khác nhau, một frame không được phụ thuộc vào frame trước nó. Lệnh `frameswarm check scene.html` tìm ra những frame còn phụ thuộc vào frame khác.

[Hướng dẫn viết trang](docs/pages.md) (tiếng Anh) giải thích cách chờ font và mô hình 3D tải xong, cách xử lý thời gian và số ngẫu nhiên, và cách dùng từng thư viện dưới đây.

## Dùng được với

Mọi thứ vẽ lên canvas: 2D, WebGL hay WebGPU, có hoặc không dùng thư viện, ví dụ three.js, Babylon.js, PixiJS, p5.js, GSAP, Lottie hay Matter.js. Mỗi hình dẫn tới một trang hoàn chỉnh. [Danh sách ví dụ](examples/README.md) có lệnh cho từng trang.

<table>
  <tr>
    <td align="center"><a href="examples/canvas-2d.html"><img src="docs/assets/examples/canvas-2d.webp" alt="Các chấm xanh và tím chuyển động thành vòng" width="138"></a><br>Canvas 2D</td>
    <td align="center"><a href="examples/shader.html"><img src="docs/assets/examples/shader.webp" alt="Những dải sóng mềm màu xanh và cam" width="138"></a><br>Shader WebGL</td>
    <td align="center"><a href="examples/three.html"><img src="docs/assets/examples/three.webp" alt="Hai dải khối hộp xoắn vào nhau" width="138"></a><br>three.js</td>
    <td align="center"><a href="examples/webgpu.html"><img src="docs/assets/examples/webgpu.webp" alt="Tấm lưới chấm sáng gợn sóng" width="138"></a><br>WebGPU</td>
    <td align="center"><a href="examples/pixi.html"><img src="docs/assets/examples/pixi.webp" alt="Xoắn ốc cánh hoa xanh lá và xanh dương" width="138"></a><br>PixiJS</td>
  </tr>
  <tr>
    <td align="center"><a href="examples/babylon.html"><img src="docs/assets/examples/babylon.webp" alt="Ô vuông gồm các khối màu nhấp nhô" width="138"></a><br>Babylon.js</td>
    <td align="center"><a href="examples/gsap.html"><img src="docs/assets/examples/gsap.webp" alt="Chữ frameswarm trên nền sọc màu" width="138"></a><br>GSAP</td>
    <td align="center"><a href="examples/lottie.html"><img src="docs/assets/examples/lottie.webp" alt="Những vòng tròn màu hở một đoạn" width="138"></a><br>Lottie</td>
    <td align="center"><a href="examples/p5.html"><img src="docs/assets/examples/p5.webp" alt="Các vòng gợn sóng vàng, lục và lam" width="138"></a><br>p5.js</td>
    <td align="center"><a href="examples/physics.html"><img src="docs/assets/examples/physics.webp" alt="Hàng trăm quả bóng màu rơi qua các chốt" width="138"></a><br>Matter.js</td>
  </tr>
</table>

## Cách dùng

Cài lệnh:

```sh
npm install --global frameswarm
```

Rồi dùng, ví dụ:

```sh
frameswarm scene.html --audio music.wav --fps 60       # có âm thanh
frameswarm "scene.html?theme=dark" --size 1080x1920    # trang đọc được tham số trên URL và cỡ cửa sổ
frameswarm scene.html --from 40 --duration 5           # chỉ giây 40 đến giây 45
frameswarm demo.html --loop --duration 10              # trang tự chạy animation, không có hàm seek
frameswarm stills scene.html --at 0.5,3,12.25          # lưu vài frame thành ảnh PNG
frameswarm check scene.html                            # tìm frame phụ thuộc vào frame khác
frameswarm doctor                                      # máy này làm được những gì
```

[Tài liệu dòng lệnh](docs/cli.md) (tiếng Anh) liệt kê mọi tuỳ chọn.

Để gọi từ Node, cài vào dự án bằng `npm install frameswarm`:

```js
import { render } from 'frameswarm';

const { frames, elapsed } = await render({ page: 'scene.html', out: 'video.mp4', fps: 60 });
```

`stills`, `check` và `doctor` cũng là các hàm. Có sẵn type cho TypeScript. Xem [tài liệu API](docs/api.md) (tiếng Anh).

### Dùng với AI agent

Nếu Claude Code, Codex, Cursor, Gemini CLI hay một coding agent khác viết cảnh cho bạn, hãy đưa cho nó [skill của frameswarm](skills/frameswarm/SKILL.md):

```sh
npx skills add mrf0xvn/frameswarm
```

Agent sẽ biết cách viết một trang render đúng, và sẽ tự kiểm tra, xem hình trước khi render. Bạn có thể yêu cầu, ví dụ: "Làm video dọc 10 giây cảnh tên lửa cất cánh bằng three.js, rồi render bằng frameswarm."

## Chạy được trên máy nào

Đây là phiên bản 0.1. Tôi đã làm hai phim trên trang này bằng nó, nhưng mới thử trên ít máy, và các tuỳ chọn còn có thể thay đổi. Tôi làm frameswarm cùng Claude, một AI coding agent. Claude viết phần lớn mã; tôi quyết định nó phải làm gì và thử trên phim của mình.

| Hệ thống | Bộ mã hoá | Đã thử với |
| --- | --- | --- |
| Windows, NVIDIA | Chrome, trên card đồ hoạ | RTX 3070, Windows 10, Chrome 159 |
| Windows, AMD hoặc Intel | Chrome, trên card đồ hoạ | chưa |
| Linux | ffmpeg, dùng card đồ hoạ nếu được | Debian 12 không có card đồ hoạ, Chromium 156 |
| macOS | Chrome, hoặc ffmpeg với VideoToolbox | chưa |

Nếu máy bạn thuộc loại "chưa" hoặc không có trong bảng, hãy chạy thử: cài lệnh, lưu [three.html](examples/three.html), chạy `frameswarm three.html --duration 60`, rồi [cho tôi biết kết quả](https://github.com/mrf0xvn/frameswarm/issues/new?template=hardware.yml). Chạy được hay không đều có ích.

## Cách hoạt động

<p>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/pipeline-vi-dark.svg">
    <img src="docs/assets/pipeline-vi-light.svg" alt="Trang được mở trong tối đa sáu trình duyệt. Mỗi trình duyệt vẽ một đoạn video và mã hoá trên GPU. Các đoạn được nối thành một file MP4 mà không phải mã hoá lại." width="640">
  </picture>
</p>

JavaScript và lệnh vẽ của một trang chạy chung một luồng, nên một trang không tận dụng hết được card đồ hoạ. Vì vậy frameswarm mở nhiều trình duyệt, mỗi trình duyệt vẽ một đoạn dài của video. Canvas được đưa thẳng vào bộ mã hoá phần cứng của Chrome. Với phim hoàn chỉnh ở trên, mỗi frame chỉ có khoảng 40 KB ra khỏi trình duyệt, thay vì 8 MB pixel. Sau đó các đoạn được nối lại mà không phải mã hoá lần nữa.

[How it works](docs/how-it-works.md) (tiếng Anh) giải thích phần còn lại: đồng hồ của trang, âm thanh, bước kiểm tra màu trên Windows, và cách xử lý khi không có bộ mã hoá phần cứng.

## Công cụ khác

frameswarm chỉ render những trang vẽ lên canvas. Với việc khác, các công cụ sau phù hợp hơn:

- [seek2mp4](https://github.com/TongDucThanhNam/seek2mp4) render được cả trang web thường, có HTML, animation CSS và video. Có thể thêm motion blur.
- [Strobe](https://github.com/hridaya423/strobe) render các dự án Remotion và HyperFrames có sẵn.
- [Remotion](https://www.remotion.dev) và [HyperFrames](https://github.com/heygen-com/hyperframes) là framework hoàn chỉnh để làm video: Remotion dùng React, HyperFrames dùng HTML.

## Tài liệu

Tất cả bằng tiếng Anh: [Cài đặt](docs/install.md) · [Viết trang](docs/pages.md) · [Dòng lệnh](docs/cli.md) · [Node API](docs/api.md) · [Cách hoạt động](docs/how-it-works.md) · [Số liệu đo](docs/benchmarks.md) · [Xử lý sự cố](docs/troubleshooting.md)

## Đóng góp

Báo lỗi, báo kết quả trên phần cứng mới và pull request đều được hoan nghênh, bằng tiếng Việt hay tiếng Anh. [CONTRIBUTING.md](CONTRIBUTING.md) hướng dẫn cài môi trường và những điều cần lưu ý. Lỗ hổng bảo mật xin gửi [qua email](SECURITY.md).

## Giấy phép

[AGPL-3.0](LICENSE). Bạn được dùng frameswarm cho mọi việc, kể cả công việc có thu tiền, và được sửa để dùng riêng. Nếu bạn đưa nó cho người khác, dù đã sửa hay chưa, dù riêng lẻ hay nằm trong một phần mềm lớn hơn, bạn phải cung cấp mã nguồn cho họ theo cùng giấy phép. Điều này cũng áp dụng khi bạn sửa nó rồi cho người khác dùng qua mạng.

**Trang và video của bạn là của bạn.** Một [quyền bổ sung](NOTICE.md) (tiếng Anh) nói rõ điều này: render một trang bằng frameswarm không khiến trang đó phải theo AGPL. Các file do frameswarm ghi ra cũng không phải theo AGPL.

[Skill](skills/frameswarm) và các [trang ví dụ](examples/README.md) theo [giấy phép MIT](skills/frameswarm/LICENSE), nên bạn cứ lấy làm điểm bắt đầu. Bộ phim không nằm trong số đó.

Nếu AGPL không hợp với sản phẩm của bạn, hãy gửi email tới foxvn.work@gmail.com để hỏi về giấy phép thương mại.
