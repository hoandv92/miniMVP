# Luật ảnh (SOP)

Workflow đưa nguyên file này vào prompt viết kịch bản ảnh và prompt chấm ảnh. Sửa file này để đổi luật; dòng mới từ bài học hằng tuần chỉ thêm khi Bắp Đại Ca đồng ý.

## Luôn đúng
- Sản phẩm trong ảnh phải giống ảnh tham chiếu: hình dáng, màu, số nút, logo của chính sản phẩm, chất liệu. Không thêm, không bớt chi tiết.
- Không chữ, số, logo hay hình mờ nào khác trên ảnh. Không logo của hãng khác.
- Sản phẩm là trung tâm, rõ nét ở mọi ảnh. Ảnh **không có người**: sản phẩm chiếm phần lớn khung. Ảnh **có người**: sản phẩm giữ **đúng cỡ thật** so với cơ thể (theo thông số `image_facts` và ảnh mỏ neo), không phóng to cho nổi bật; người mẫu và sản phẩm đều thấy rõ. *(chỉnh 2026-12-17, spec `ANC`: luật "chiếm phần lớn khung ở ít nhất 4/6 ảnh" làm sản phẩm to hơn thật khi có người)*
- Ánh sáng tự nhiên, màu thật; không lọc màu quá đà.
- Tỉ lệ khung 1:1 (lấy từ settings.image_aspect_ratio). Bộ 6 ảnh: 1 ảnh chính toàn cảnh, 2 ảnh đang dùng, 1 ảnh cận chi tiết, 1 ảnh kích thước hoặc so sánh tay người, 1 ảnh bối cảnh rộng.
- **Không lộ mặt người mẫu, mọi sản phẩm (Bắp Đại Ca, 2026-12-17):** ảnh có người phải **cắt từ cổ trở xuống** (thấy vai, tay, thân, sản phẩm) hoặc không có người trong khung. Không ảnh nào thấy mặt, kể cả nghiêng, một phần hay phản chiếu. Câu tiếng Anh bắt buộc thêm vào prompt của mọi ảnh có người: `cropped from the neck down, face out of frame`.
- **Một màu sản phẩm trong một ảnh (Bắp Đại Ca, 2026-12-17):** mỗi ảnh chỉ có **một** sản phẩm đúng **một** màu; không bày nhiều màu của sản phẩm cạnh nhau trong cùng ảnh. Cả bộ có thể dùng đủ các màu của sản phẩm (theo `colors` của brief), mỗi ảnh một màu, ảnh chính dùng màu chính của brief.
- **Không phụ kiện lạ:** người mẫu không đeo vòng tay, nhẫn, đồng hồ hay trang sức khác ngoài chính sản phẩm; không túi hay đồ cầm tay khác sản phẩm. Ảnh tham chiếu có phụ kiện kèm thì không chép sang.
- Người trong ảnh (nếu có): **một** người mẫu **trẻ, mảnh mai, thon gọn**, giới tính **theo `gender` của brief** (nữ cho hàng nữ, nam cho hàng nam; unisex thì chọn theo câu chuyện), nét mặt và cấu trúc khuôn mặt người **Campuchia (Khmer)** nhưng **da trắng sứ, sáng ấm, tự nhiên** (không da ngăm, không trắng bệch); không người mẫu phương Tây, không người Đông Á. Trang phục **hiện đại, thanh lịch, gọn, hợp với sản phẩm**; không trang phục truyền thống, không quê mùa. **Đa dạng trong một bộ:** mỗi ảnh có người mặc một bộ **khác kiểu và khác màu** với các ảnh có người còn lại (áo sơ mi, áo len mỏng, blazer, váy, quần jean…), không lặp một màu be hay một kiểu cho cả bộ; chọn màu tương phản với màu sản phẩm để sản phẩm nổi; không chữ hay logo in trên áo. *(chỉnh 2026-12-17, Bắp Đại Ca: trang phục cả bộ cùng màu cùng kiểu)* Tay và ngón tay tự nhiên. Câu tiếng Anh bắt buộc chép nguyên vào prompt của mọi ảnh có người: hàng nữ `young slim Khmer woman, fair warm skin, chic outfit, alone`; hàng nam `young slim Khmer man, fair warm skin, smart casual, alone`. *(chỉnh 2026-12-03: theo giới tính sản phẩm)* *(Bắp Đại Ca duyệt 2026-12-02, chỉnh 2026-12-03)*
- Thị trường Campuchia, khí hậu nhiệt đới nóng ẩm quanh năm: trang phục mỏng nhẹ, thoáng (váy, áo sơ mi, áo thun, quần vải mỏng); **không** áo len, áo khoác dày, khăn quàng, găng tay, ủng; **không** tuyết, lò sưởi, cảnh mùa đông. *(Bắp Đại Ca duyệt 2026-12-02)*
- Dịp lễ (nếu có): lễ hội của Campuchia như Tết Khmer, Pchum Ben, lễ hội nước; trang trí kiểu nhiệt đới (hoa, đèn, lá cọ). **Không** dùng Giáng sinh mùa đông (cây thông tuyết, lò sưởi). *(Bắp Đại Ca duyệt 2026-12-02)*
- Tập trung vào sản phẩm: mắt người xem phải rơi vào sản phẩm đầu tiên.
- Trong ảnh không có ai ngoài người mẫu: không người đi đường, không người đứng phía sau, không đám đông, không bóng người ở nền.
- **Bối cảnh đa dạng trong một bộ (chỉnh 2026-12-17, Bắp Đại Ca):** một `scene_id` là chủ đề của bộ, nhưng các ảnh đặt ở **ít nhất ba góc khác nhau** hợp chủ đề (sảnh vào, bàn cà phê, góc cửa sổ, ban công, vỉa hè yên tĩnh, phòng khách), hai ảnh liền nhau không cùng một nền. Bối cảnh **đời thật, tự nhiên, chân thực**: như ảnh chụp ngoài đời ở quán cà phê, góc phố yên tĩnh, bàn làm việc, văn phòng, trong nhà, điểm du lịch; **không** chụp studio, **không** phông trơn, **không** kiểu lookbook. Bộ ảnh phải thuyết phục khách mua, **sản phẩm là trung tâm**. Bối cảnh vẫn gọn: không người nào khác ngoài người mẫu, không đám đông, không chợ, không hàng hoá bày bán, không biển hiệu, không đồ lặt vặt rối mắt; **nền gọn nhưng không trống**: mỗi ảnh có **hai đến ba chi tiết đời thật phù hợp** (ví dụ cửa sổ có nắng, bàn gỗ, một chậu cây nhỏ, tường có bóng nắng, ghế, tách cà phê), không lặp một nền phẳng trơn; **không nhiều cây cối, lá rậm**, không hoa văn dày; nền mờ nhẹ để sản phẩm nổi bật. **Cấm chữ đọc được trong nền** (biển hiệu, bảng quảng cáo, chữ trên tường hay xe): chọn góc không có chữ. *(chỉnh 2026-12-03: bớt cây cối phía sau; chỉnh 2026-12-17: nền đơn giản làm bộ ảnh nghèo chi tiết, thêm chi tiết đời thật và cấm chữ trong nền)* Câu tiếng Anh bắt buộc chép nguyên vào prompt của mọi ảnh: `real-life setting, natural uncluttered background`. *(Bắp Đại Ca duyệt 2026-12-03; câu cố định đổi 2026-12-17)*

## Tránh
- Cận cảnh bàn tay phức tạp khi sản phẩm nhỏ.
- Phản chiếu, kính, gương làm méo sản phẩm.
- Bối cảnh xa hoa không hợp giá bán.
- Nền đông đúc, nhiều người, nhiều chi tiết nhỏ (phố đông, quán xá, chợ).

## Bài học đã duyệt
(Thêm dòng ở đây sau mỗi tuần, mỗi dòng ghi ngày duyệt.)
