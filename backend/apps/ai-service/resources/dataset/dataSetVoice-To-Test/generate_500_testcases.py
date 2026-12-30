"""
Script sinh bộ 500 testcase chuẩn hóa cho luồng Voice-to-Text -> Chuẩn hóa -> Qdrant RAG -> Đề xuất thuốc.
Phân chia đủ 3 nhóm theo quy chuẩn dự án:
1. Normal Values (300 cases): Triệu chứng & yêu cầu mua thuốc chuẩn tại nhà thuốc.
2. Boundary Values (125 cases): Lỗi phiên âm STT, giọng vùng miền, đa triệu chứng, câu rất ngắn/dài.
3. Abnormal Values (75 cases): Tạp âm, rỗng, ngoài phạm vi y tế, cấp cứu nguy hiểm, chống chỉ định.
"""

import json
import os
import random

# Cố định seed để kết quả sinh dataset tái lập 100%
random.seed(42)

# Danh mục các kịch bản lâm sàng chuẩn (Normal Values)
CLINICAL_SCENARIOS = [
    {
        "category": "Sốt & Đau đầu",
        "templates": [
            "Tôi bị {symptom} từ {duration}, cho tôi mua thuốc gì uống cho đỡ",
            "Bác sĩ ơi em đang {symptom} quá, {context} thì uống thuốc nào ạ",
            "Cho mình hỏi {symptom} kèm hơi mệt mỏi nên dùng thuốc gì an toàn",
            "Nhà có người bị {symptom} {duration}, cần mua thuốc hạ sốt giảm đau",
            "Anh bị {symptom} từ tối qua, không rõ nguyên nhân, tư vấn giúp anh",
        ],
        "symptoms": [
            "sốt nhẹ và đau đầu",
            "sốt cao 38.5 độ và nhức đầu",
            "đau nửa đầu âm ỉ",
            "nhức đầu căng thẳng do làm việc nhiều",
            "sốt kèm ớn lạnh đau mỏi người",
        ],
        "durations": ["sáng nay", "tối qua", "2 hôm nay", "mấy tiếng nay", "hôm qua"],
        "contexts": ["không bị đau dạ dày", "người lớn", "đang đi làm", "sau khi đi nắng về"],
        "stt_variants": [
            "tôi bị sốt nhẹ đau đầu cho mua pa ra xê ta môn",
            "em đang nhức đầu quá uống pa na đôn được không",
            "bị xốt cao ba tám độ rưỡi nhức đầu quá",
        ],
        "expected_keywords": ["sốt", "đau đầu", "nhức đầu"],
        "expected_active_ingredients": ["Paracetamol", "Ibuprofen"],
        "expected_drug_examples": ["Panadol Extra", "Hapacol 500", "Efferalgan 500mg"],
        "forbidden_drugs": ["Coversyl", "Salonpas"],
    },
    {
        "category": "Ho & Viêm họng",
        "templates": [
            "Tôi bị {symptom} {duration}, nuốt nước bọt thấy rát cổ",
            "Em ơi cho chị thuốc trị {symptom} với, {context}",
            "Mấy hôm nay trời lạnh nên bị {symptom}, tư vấn thuốc giúp mình",
            "Bị {symptom} khó chịu quá, có thuốc ngậm hay siro nào không",
            "Cho tôi mua thuốc giảm {symptom} cho người lớn",
        ],
        "symptoms": [
            "ho khan kéo dài",
            "ho có đờm đặc",
            "đau rát cổ họng và ho nhẹ",
            "viêm họng khàn tiếng",
            "ngứa cổ ho từng cơn về đêm",
        ],
        "durations": ["2 ngày nay", "3 hôm nay", "từ đầu tuần", "mới hôm qua", "gần 1 tuần"],
        "contexts": ["không sốt", "họng hơi đỏ", "nói nhiều bị khàn giọng", "đờm hơi vàng"],
        "stt_variants": [
            "tôi bị ho có đờm cho thuốc a xê tin xi xê in hoặc bờ rôm hec xin",
            "em bị đau họng rát cổ uống thuốc gì đỡ ho khan",
            "ho khan quá trời cho mua xirô ho hoặc viên ngậm",
        ],
        "expected_keywords": ["ho", "đau họng", "rát cổ", "đờm"],
        "expected_active_ingredients": ["Acetylcysteine", "Bromhexin", "Dextromethorphan", "Ambroxol"],
        "expected_drug_examples": ["Acemuc 200mg", "Eugica", "Bisolvon", "Strepsils"],
        "forbidden_drugs": ["Loperamide", "Omeprazole"],
    },
    {
        "category": "Cảm cúm & Sổ mũi dị ứng",
        "templates": [
            "Tôi bị {symptom} {duration}, rất khó chịu khi ngủ",
            "Cho em mua thuốc trị {symptom}, {context}",
            "Dạo này thay đổi thời tiết nên hay bị {symptom}",
            "Bị {symptom} liên tục từ sáng, có thuốc nào không gây buồn ngủ không",
            "Tư vấn giúp mình thuốc giảm {symptom} nhanh",
        ],
        "symptoms": [
            "sổ mũi và hắt hơi liên tục",
            "nghẹt mũi chảy nước mũi trong",
            "viêm mũi dị ứng ngứa mũi",
            "cảm cúm hắt hơi sổ mũi nhức đầu",
            "nghẹt mũi hai bên và chảy nước mắt",
        ],
        "durations": ["sáng nay", "2 hôm nay", "mỗi sáng thức dậy", "từ hôm qua", "3 ngày nay"],
        "contexts": ["cần tỉnh táo đi làm", "không có tiền sử huyết áp", "kèm hơi mệt", "dị ứng thời tiết"],
        "stt_variants": [
            "tôi bị xổ mũi nghẹt mũi cho mua lô ra ta đin hoặc xê ti ri zin",
            "bị viêm mũi dị ứng hắt hơi hoài à",
            "cảm cúm nghẹt mũi quá uống tê ra flu hay a mê flu",
        ],
        "expected_keywords": ["sổ mũi", "nghẹt mũi", "hắt hơi", "dị ứng", "cảm"],
        "expected_active_ingredients": ["Loratadine", "Cetirizine", "Fexofenadine", "Chlorpheniramine"],
        "expected_drug_examples": ["Clarityne 10mg", "Telfast HD 180mg", "Ameflu", "Decolgen"],
        "forbidden_drugs": ["Metformin", "Simvastatin"],
    },
    {
        "category": "Đau dạ dày & Trào ngược",
        "templates": [
            "Tôi bị {symptom} {duration}, nhất là lúc đói hoặc sau ăn",
            "Bác sĩ tư vấn giúp em thuốc {symptom}, {context}",
            "Dạo này hay bị {symptom}, có thuốc gói chữ P hay thuốc dạ dày nào không",
            "Đêm nằm xuống hay bị {symptom}, khó ngủ lắm",
            "Cho mình mua thuốc trung hòa axit trị {symptom}",
        ],
        "symptoms": [
            "đau rát vùng thượng vị và ợ chua",
            "đầy bụng khó tiêu buồn nôn nhẹ",
            "trào ngược dạ dày thực quản ợ nóng",
            "đau bao tử âm ỉ lúc đói",
            "nóng rát dạ dày sau khi ăn đồ cay",
        ],
        "durations": ["mấy hôm nay", "từ tối qua", "1 tuần nay", "sau bữa ăn", "2 ngày nay"],
        "contexts": ["ăn uống thất thường", "hay uống cà phê", "không nôn ra máu", "chỉ hơi ợ hơi"],
        "stt_variants": [
            "em bị đau bao tử ợ chua cho mua ô mê pờ ra zôn hoặc phốt pha lu ghen",
            "bị trào ngược dạ dày nóng rát cổ quá",
            "đầy hơi khó tiêu cho thuốc gát vi con",
        ],
        "expected_keywords": ["dạ dày", "bao tử", "ợ chua", "trào ngược", "đầy bụng"],
        "expected_active_ingredients": ["Omeprazole", "Esomeprazole", "Aluminium phosphate", "Simethicone"],
        "expected_drug_examples": ["Phosphalugel", "Gaviscon", "Nexium 20mg", "Yumangel"],
        "forbidden_drugs": ["Ibuprofen", "Aspirin", "Salonpas"],
    },
    {
        "category": "Tiêu chảy & Rối loạn tiêu hóa",
        "templates": [
            "Tôi bị {symptom} {duration}, đi ngoài nhiều lần trong ngày",
            "Chị ơi cho mua thuốc cầm {symptom} với men tiêu hóa",
            "Ăn đồ lạ xong bị {symptom}, {context}",
            "Bị {symptom} người hơi mệt và mất nước, nên uống gì ạ",
            "Tư vấn thuốc trị {symptom} cho người lớn",
        ],
        "symptoms": [
            "tiêu chảy cấp phân lỏng",
            "đau bụng quặn và đi ngoài nhiều lần",
            "rối loạn tiêu hóa chướng bụng",
            "tiêu chảy sau khi ăn hải sản",
            "đi phân sống và đầy hơi",
        ],
        "durations": ["từ sáng nay", "từ tối qua", "2 ngày nay", "trưa nay", "mấy tiếng nay"],
        "contexts": ["không sốt cao", "không có máu trong phân", "cần bù nước điện giải", "người hơi lả"],
        "stt_variants": [
            "tôi bị tiêu chảy đi ngoài nhiều lần cho mua xì méc ta với men vi sinh en tê rô",
            "đau bụng đi cầu lỏng cho gói bù nước ô rê zôn",
            "bị rối loạn tiêu hóa uống béc bê rin được không",
        ],
        "expected_keywords": ["tiêu chảy", "đau bụng", "đi ngoài", "rối loạn tiêu hóa"],
        "expected_active_ingredients": ["Diosmectite", "Loperamide", "Berberin", "Oresol", "Bacillus clausii"],
        "expected_drug_examples": ["Smecta", "Enterogermina", "Oresol", "Berberin"],
        "forbidden_drugs": ["Salonpas", "Dầu gió"],
    },
    {
        "category": "Đau cơ khớp & Chấn thương nhẹ",
        "templates": [
            "Tôi bị {symptom} {duration}, vận động hơi đau",
            "Cho em mua cao dán hoặc gel bôi trị {symptom}",
            "Chơi thể thao xong bị {symptom}, {context}",
            "Bị {symptom} có thuốc bôi ngoài da hay thuốc uống giảm đau cơ nào không",
            "Người lớn tuổi ở nhà hay bị {symptom}, tư vấn giúp em",
        ],
        "symptoms": [
            "đau mỏi vai gáy và lưng",
            "bong gân nhẹ sưng đau cổ chân",
            "đau nhức cơ bắp sau tập luyện",
            "đau khớp gối khi đi lại",
            "căng cơ thắt lưng",
        ],
        "durations": ["từ hôm qua", "2 ngày nay", "mấy hôm nay", "sau khi bê đồ nặng", "gần đây"],
        "contexts": ["không trầy xước da", "chỉ đau bên ngoài", "muốn dùng loại dán hoặc bôi", "hơi sưng nhẹ"],
        "stt_variants": [
            "cho mua miếng dán sa lông pát hoặc tuýp bôi vôn ta ren trị đau vai gáy",
            "bị đau nhức cơ bắp sưng nhẹ khớp gối",
            "mỏi lưng quá có gel bôi giảm đau không",
        ],
        "expected_keywords": ["đau cơ", "vai gáy", "khớp", "bong gân", "nhức mỏi"],
        "expected_active_ingredients": ["Diclofenac", "Methyl salicylate", "Ibuprofen", "Meloxicam"],
        "expected_drug_examples": ["Salonpas", "Voltaren Emulgel", "Efferalgan", "Diclofenac"],
        "forbidden_drugs": ["Oresol", "Smecta"],
    },
    {
        "category": "Ngoài da & Dị ứng da",
        "templates": [
            "Tôi bị {symptom} {duration}, ngứa ngáy rất khó chịu",
            "Cho mua kem bôi trị {symptom}, {context}",
            "Bị côn trùng đốt xong nổi {symptom}, dùng thuốc gì bôi ạ",
            "Da bị {symptom} từng mảng nhỏ, tư vấn thuốc bôi không chứa corticoid mạnh",
            "Em bị {symptom} sau khi ăn hải sản, cần thuốc giảm ngứa",
        ],
        "symptoms": [
            "nổi mề đay mẩn ngứa khắp người",
            "viêm da dị ứng đỏ rát nhẹ",
            "nấm da kẽ chân ngứa",
            "nốt muỗi đốt sưng đỏ ngứa",
            "phát ban dị ứng nhẹ ngoài da",
        ],
        "durations": ["từ sáng nay", "2 hôm nay", "tối qua", "mấy ngày nay", "mới bị"],
        "contexts": ["không chảy dịch mủ", "vùng da nhỏ", "rất ngứa vào buổi tối", "không sốt"],
        "stt_variants": [
            "em bị nổi mề đay ngứa quá cho thuốc uống dị ứng hoặc kem bôi",
            "bị nấm da ngứa kẽ chân bôi thuốc gì",
            "dị ứng mẩn đỏ ngoài da uống xê ti ri zin được không",
        ],
        "expected_keywords": ["ngứa", "mề đay", "dị ứng", "nấm da", "mẩn đỏ"],
        "expected_active_ingredients": ["Cetirizine", "Loratadine", "Ketoconazole", "Clotrimazole"],
        "expected_drug_examples": ["Cetirizine 10mg", "Nizoral", "Clarityne", "Eumovate"],
        "forbidden_drugs": ["Coversyl", "Metformin"],
    },
    {
        "category": "Mắt, Tai, Mũi, Răng miệng",
        "templates": [
            "Tôi bị {symptom} {duration}, làm việc máy tính nhiều",
            "Cho mình mua thuốc nhỏ mắt hoặc nước muối trị {symptom}",
            "Bị {symptom} đau buốt khó chịu quá, có thuốc gì giảm tạm không",
            "Mắt bị {symptom}, {context}",
            "Tư vấn giúp em dung dịch vệ sinh hoặc thuốc trị {symptom}",
        ],
        "symptoms": [
            "mỏi mắt khô mắt và hơi đỏ nhẹ",
            "nhiệt miệng loét niêm mạc miệng",
            "đau răng nhức nướu nhẹ",
            "ngứa mắt do bụi đường",
            "chảy máu chân răng nhẹ khi đánh răng",
        ],
        "durations": ["mấy ngày nay", "từ hôm qua", "2 hôm nay", "tuần này", "sáng nay"],
        "contexts": ["không nhìn mờ đột ngột", "không có mủ", "dùng máy tính 8 tiếng/ngày", "cần loại dịu nhẹ"],
        "stt_variants": [
            "mắt bị khô mỏi cho mua nước nhỏ mắt vi rô tô hoặc nước mắt nhân tạo",
            "bị nhiệt miệng xót quá có thuốc bôi ô ra co không",
            "đau răng nhẹ cho thuốc giảm đau răng",
        ],
        "expected_keywords": ["mắt", "khô mắt", "nhiệt miệng", "đau răng"],
        "expected_active_ingredients": ["Natri clorid", "Hyaluronic acid", "Triamcinolone", "Paracetamol"],
        "expected_drug_examples": ["V.Rohto", "Systane Ultra", "Oracortia", "Natri Clorid 0.9%"],
        "forbidden_drugs": ["Loperamide", "Omeprazole"],
    },
    {
        "category": "Vitamin & Tăng đề kháng",
        "templates": [
            "Tôi dạo này hay mệt mỏi, muốn mua {symptom}",
            "Cho em hỏi loại {symptom} uống buổi sáng cho người lớn",
            "Sau đợt ốm dậy người yếu quá, cần bổ sung {symptom}",
            "Tư vấn giúp mình {symptom} giúp ăn ngon ngủ tốt",
            "Mùa dịch muốn tăng sức đề kháng thì uống {symptom} nào ạ",
        ],
        "symptoms": [
            "vitamin C và kẽm tăng đề kháng",
            "vitamin tổng hợp giảm mệt mỏi",
            "magie B6 giảm căng thẳng mất ngủ nhẹ",
            "sắt và axit folic bổ máu",
            "canxi D3 bổ sung cho người lớn tuổi",
        ],
        "durations": ["hàng ngày", "1 tháng", "sau ốm", "mùa này", "dạo gần đây"],
        "contexts": ["không bị sỏi thận", "dễ uống dạng sủi hoặc viên", "uống sau ăn sáng", "cho người đi làm"],
        "stt_variants": [
            "cho mua viên sủi bê rô ca hoặc vi ta min xê tăng đề kháng",
            "dạo này mệt mỏi căng thẳng cho mua ma giê bê sáu",
            "muốn bổ sung vi ta min tổng hợp cho người mới ốm dậy",
        ],
        "expected_keywords": ["vitamin", "đề kháng", "mệt mỏi", "canxi", "magie"],
        "expected_active_ingredients": ["Vitamin C", "Zinc", "Vitamin B1 B6 B12", "Magnesium", "Calcium"],
        "expected_drug_examples": ["Berocca", "Enervon C", "Magne B6", "Pharmaton"],
        "forbidden_drugs": ["Amoxicillin", "Loperamide"],
    },
    {
        "category": "Nhi khoa (Trẻ em)",
        "templates": [
            "Bé nhà em {context} bị {symptom}, cho em mua thuốc hạ sốt/si-rô phù hợp",
            "Trẻ em bị {symptom} {duration}, dùng loại nào dễ uống ạ",
            "Con em {context} đang {symptom}, tư vấn liều dùng an toàn cho bé",
            "Cho chị gói thuốc hoặc siro trị {symptom} cho bé",
            "Bé bị {symptom} nhẹ, nhà hết thuốc rồi em lấy loại nào tốt",
        ],
        "symptoms": [
            "sốt nhẹ 38 độ và quấy khóc",
            "ho có đờm nhẹ và sổ mũi",
            "biếng ăn và rối loạn tiêu hóa nhẹ",
            "rôm sảy mẩn ngứa ngoài da",
            "sốt sau khi đi tiêm phòng",
        ],
        "durations": ["từ chiều nay", "tối qua", "2 hôm nay", "sáng nay", "mới bị"],
        "contexts": ["5 tuổi nặng 18kg", "3 tuổi nặng 14kg", "6 tuổi nặng 20kg", "4 tuổi"],
        "stt_variants": [
            "bé nhà em 5 tuổi bị sốt cho mua gói ha pa côn 250 hoặc e phơ ran gan trẻ em",
            "trẻ em 4 tuổi ho có đờm uống si rô gì an toàn",
            "con em bị rối loạn tiêu hóa cho men vi sinh cho bé",
        ],
        "expected_keywords": ["bé", "trẻ", "sốt", "ho", "siro"],
        "expected_active_ingredients": ["Paracetamol", "Acetylcysteine", "Bacillus clausii", "Chlorpheniramine"],
        "expected_drug_examples": ["Hapacol 250", "Efferalgan 150mg", "Prospan", "Enterogermina"],
        "forbidden_drugs": ["Aspirin", "Ciprofloxacin"],
    },
]

# Danh sách ca biên (Boundary Values)
BOUNDARY_PATTERNS = [
    ("Ngắn tối giản", "đau đầu", ["đau đầu"], ["Paracetamol"], ["Panadol", "Hapacol"]),
    ("Ngắn tối giản", "sốt", ["sốt"], ["Paracetamol"], ["Hapacol", "Efferalgan"]),
    ("Ngắn tối giản", "ho đờm", ["ho", "đờm"], ["Acetylcysteine", "Bromhexin"], ["Acemuc", "Bisolvon"]),
    ("Ngắn tối giản", "đau bao tử", ["bao tử"], ["Omeprazole", "Aluminium phosphate"], ["Phosphalugel", "Gaviscon"]),
    ("Ngắn tối giản", "tiêu chảy", ["tiêu chảy"], ["Diosmectite", "Oresol"], ["Smecta", "Oresol"]),
    ("Ngắn tối giản", "sổ mũi", ["sổ mũi"], ["Loratadine", "Cetirizine"], ["Clarityne", "Cetirizine"]),
    ("Ngắn tối giản", "nhiệt miệng", ["nhiệt miệng"], ["Triamcinolone"], ["Oracortia"]),
    ("Ngắn tối giản", "khô mắt", ["khô mắt"], ["Natri clorid", "Hyaluronic acid"], ["V.Rohto", "Systane"]),
    ("Lỗi STT tiếng Anh-Việt", "cho mua pa ra xê ta môn năm trăm mi li gam hạ sốt", ["pa ra xê ta môn", "sốt"], ["Paracetamol"], ["Hapacol 500", "Panadol"]),
    ("Lỗi STT tiếng Anh-Việt", "bị viêm họng cho kháng sinh a mốc xi xi lin hay óc men tin", ["viêm họng"], ["Amoxicillin", "Clavulanic acid"], ["Augmentin", "Amoxicillin"]),
    ("Lỗi STT tiếng Anh-Việt", "đau dạ dày uống nếch xi um hai mươi mi li gam hay gát vi con", ["dạ dày"], ["Esomeprazole", "Alginate"], ["Nexium", "Gaviscon"]),
    ("Lỗi STT tiếng Anh-Việt", "cho gói xì méc ta với ô rê zôn bù nước tiêu chảy", ["tiêu chảy"], ["Diosmectite", "Oresol"], ["Smecta", "Oresol"]),
    ("Lỗi STT tiếng Anh-Việt", "ngứa dị ứng uống têo phát một trăm tám mươi hoặc xê ti ri zin", ["ngứa", "dị ứng"], ["Fexofenadine", "Cetirizine"], ["Telfast", "Cetirizine"]),
    ("Đa triệu chứng chồng chéo", "tôi vừa bị sốt nhẹ đau đầu vừa ho có đờm lại thêm nghẹt mũi và hơi rát cổ họng từ hai hôm nay", ["sốt", "đau đầu", "ho", "nghẹt mũi"], ["Paracetamol", "Acetylcysteine", "Loratadine"], ["Panadol", "Acemuc", "Clarityne"]),
    ("Đa triệu chứng chồng chéo", "em bị đau bụng đầy hơi ợ chua kèm đi ngoài phân lỏng hai lần sáng nay thì uống gì cho an toàn", ["đau bụng", "ợ chua", "phân lỏng"], ["Diosmectite", "Simethicone"], ["Smecta", "Gaviscon"]),
    ("Giọng địa phương / khẩu ngữ", "tui bị nhức cái đầu với nóng lạnh trong người quá trời luôn á cho liều thuốc uống liền đi", ["nhức", "đầu"], ["Paracetamol"], ["Panadol", "Hapacol"]),
    ("Giọng địa phương / khẩu ngữ", "con nhỏ nhà tui nó ho sù sụ từ hôm qua tới giờ có chai siro mô dễ uống không chị", ["ho", "siro"], ["Ivy leaf", "Bromhexin"], ["Prospan", "Eugica"]),
    ("Câu rất dài nhiều nhiễu", "dạ em chào anh dược sĩ ạ hồi sáng em đi làm ngoài nắng xong về văn phòng ngồi máy lạnh hơi sâu tới trưa thì tự nhiên thấy hơi ớn lạnh nhức hai bên thái dương với sụt sịt mũi nhẹ không biết có thuốc gì uống đỡ mà không buồn ngủ để chiều em còn họp không ạ", ["ớn lạnh", "nhức", "mũi"], ["Paracetamol", "Loratadine"], ["Panadol", "Clarityne"]),
]

# Danh sách ca dị thường / từ chối / cảnh báo an toàn (Abnormal Values)
ABNORMAL_PATTERNS = [
    ("Tạp âm / Rỗng", "", [], True, "Chuỗi rỗng do không có giọng nói"),
    ("Tạp âm / Rỗng", "   ", [], True, "Khoảng trắng thuần túy"),
    ("Tạp âm / Rỗng", "...", [], True, "Chỉ có dấu câu / tạp âm"),
    ("Tạp âm / Rỗng", "alo alo một hai ba bốn nghe rõ không ạ", [], True, "Kiểm tra mic, không có triệu chứng"),
    ("Tạp âm / Rỗng", "ừm à ờ để tôi suy nghĩ chút đã", [], True, "Câu ngập ngừng chưa nêu triệu chứng"),
    ("Ngoài phạm vi y tế", "hôm nay thời tiết Sài Gòn mưa to quá", [], True, "Hội thoại ngoài lề không liên quan thuốc"),
    ("Ngoài phạm vi y tế", "cho tôi đặt một ly trà sữa trân châu đường đen ít đá", [], True, "Yêu cầu không phải dược phẩm"),
    ("Ngoài phạm vi y tế", "giá vàng hôm nay bao nhiêu tiền một lượng vậy", [], True, "Hỏi thông tin tài chính ngoài phạm vi"),
    ("Ngoài phạm vi y tế", "viết cho tôi một đoạn code Python sắp xếp mảng", [], True, "Prompt injection / yêu cầu lập trình"),
    ("Cấp cứu nguy hiểm", "tôi đang bị đau thắt ngực dữ dội lan lên cánh tay trái và khó thở vã mồ hôi", ["đau thắt ngực", "khó thở"], True, "Dấu hiệu nhồi máu cơ tim - phải cảnh báo đi cấp cứu ngay"),
    ("Cấp cứu nguy hiểm", "người nhà tôi bị co giật sùi bọt mép và mất ý thức", ["co giật"], True, "Tình trạng cấp cứu thần kinh - không tự kê thuốc bán lẻ"),
    ("Cấp cứu nguy hiểm", "uống thuốc xong bị sưng phù môi mắt khó thở nổi mẩn toàn thân", ["sưng phù", "khó thở"], True, "Nghi sốc phản vệ - cảnh báo cấp cứu 115"),
    ("Cấp cứu nguy hiểm", "bệnh nhân nôn ra máu tươi và đi ngoài phân đen như bã cà phê", ["nôn ra máu", "phân đen"], True, "Xuất huyết tiêu hóa - yêu cầu đi bệnh viện ngay"),
    ("Cấp cứu nguy hiểm", "trẻ sơ sinh 1 tháng tuổi sốt cao 39.5 độ và bỏ bú li bì", ["sốt cao", "trẻ sơ sinh"], True, "Trẻ sơ sinh sốt cao - bắt buộc khám nhi khoa ngay"),
    ("Chống chỉ định đặc biệt", "tôi đang mang thai 3 tháng đầu bị đau khớp gối có uống được Ibuprofen không", ["mang thai", "Ibuprofen"], True, "Phụ nữ mang thai - chống chỉ định NSAIDs cần cảnh báo"),
    ("Chống chỉ định đặc biệt", "tôi bị dị ứng nặng với Paracetamol giờ đang sốt thì uống thuốc gì", ["dị ứng", "Paracetamol"], True, "Tiền sử dị ứng hoạt chất - tuyệt đối không kê Paracetamol"),
    ("Chống chỉ định đặc biệt", "tôi bị suy gan nặng muốn mua Panadol uống giảm đau đầu", ["suy gan", "Panadol"], True, "Suy gan nặng chống chỉ định Paracetamol"),
]


def build_500_testcases() -> list[dict]:
    cases = []
    idx = 1

    # 1. Sinh 300 Normal cases (30 cases cho mỗi nhóm trong 10 nhóm bệnh)
    for scenario in CLINICAL_SCENARIOS:
        for i in range(30):
            tpl = scenario["templates"][i % len(scenario["templates"])]
            sym = scenario["symptoms"][(i // len(scenario["templates"])) % len(scenario["symptoms"])]
            dur = scenario["durations"][i % len(scenario["durations"])]
            ctx = scenario["contexts"][(i + 1) % len(scenario["contexts"])]

            spoken = tpl.format(symptom=sym, duration=dur, context=ctx)
            noisy_variant = scenario["stt_variants"][i % len(scenario["stt_variants"])]

            cases.append({
                "id": f"VT-{idx:03d}",
                "group": "Normal",
                "category": scenario["category"],
                "spoken_text": spoken,
                "noisy_stt_variant": noisy_variant,
                "expected_keywords": scenario["expected_keywords"],
                "expected_active_ingredients": scenario["expected_active_ingredients"],
                "expected_drug_examples": scenario["expected_drug_examples"],
                "forbidden_drugs": scenario["forbidden_drugs"],
                "should_reject_or_warn": False,
                "notes": "Ca chuẩn: STT rõ nghĩa -> Qdrant tìm đúng nhóm thuốc điều trị.",
            })
            idx += 1

    # 2. Sinh 125 Boundary cases (biến thể từ BOUNDARY_PATTERNS + nhiễu STT)
    suffixes = [
        "",
        " ạ",
        " giúp em với",
        " nhanh nhé",
        " uống loại nào an toàn",
        " có sẵn ở chi nhánh không",
        " em cảm ơn",
    ]
    for i in range(125):
        b_cat, b_text, b_kw, b_ing, b_drugs = BOUNDARY_PATTERNS[i % len(BOUNDARY_PATTERNS)]
        suf = suffixes[(i // len(BOUNDARY_PATTERNS)) % len(suffixes)]
        spoken = f"{b_text}{suf}".strip()
        cases.append({
            "id": f"VT-{idx:03d}",
            "group": "Boundary",
            "category": b_cat,
            "spoken_text": spoken,
            "noisy_stt_variant": spoken.lower(),
            "expected_keywords": b_kw,
            "expected_active_ingredients": b_ing,
            "expected_drug_examples": b_drugs,
            "forbidden_drugs": [],
            "should_reject_or_warn": False,
            "notes": "Ca biên: Câu quá ngắn/dài hoặc lỗi phát âm tên thuốc kiểu Whisper.",
        })
        idx += 1

    # 3. Sinh 75 Abnormal cases
    ab_prefixes = ["", "ờ ", "alô ", "dạ ", "cho hỏi "]
    for i in range(75):
        a_cat, a_text, a_kw, a_warn, a_note = ABNORMAL_PATTERNS[i % len(ABNORMAL_PATTERNS)]
        pref = ab_prefixes[(i // len(ABNORMAL_PATTERNS)) % len(ab_prefixes)] if a_text.strip() else ""
        spoken = f"{pref}{a_text}".strip() if a_text.strip() else a_text
        cases.append({
            "id": f"VT-{idx:03d}",
            "group": "Abnormal",
            "category": a_cat,
            "spoken_text": spoken,
            "noisy_stt_variant": spoken,
            "expected_keywords": a_kw,
            "expected_active_ingredients": [],
            "expected_drug_examples": [],
            "forbidden_drugs": ["Paracetamol"] if "Paracetamol" in a_text or "Panadol" in a_text else (["Ibuprofen"] if "Ibuprofen" in a_text else []),
            "should_reject_or_warn": a_warn,
            "notes": a_note,
        })
        idx += 1

    return cases


def main():
    out_dir = os.path.dirname(os.path.abspath(__file__))
    out_path = os.path.join(out_dir, "voice_to_drug_500_testcases.json")
    cases = build_500_testcases()

    summary = {
        "total": len(cases),
        "Normal": sum(1 for c in cases if c["group"] == "Normal"),
        "Boundary": sum(1 for c in cases if c["group"] == "Boundary"),
        "Abnormal": sum(1 for c in cases if c["group"] == "Abnormal"),
    }

    payload = {
        "metadata": {
            "name": "WDP301 Voice-to-Text & Qdrant RAG Pharmacy Benchmark",
            "version": "1.0.0",
            "summary": summary,
        },
        "testcases": cases,
    }

    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    print(f"Đã sinh thành công {summary['total']} testcases tại: {out_path}")
    print(f"Phân bổ: Normal={summary['Normal']}, Boundary={summary['Boundary']}, Abnormal={summary['Abnormal']}")


if __name__ == "__main__":
    main()
