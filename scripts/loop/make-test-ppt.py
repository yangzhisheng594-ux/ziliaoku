from pptx import Presentation
from pptx.util import Inches, Pt
from pptx.dml.color import RGBColor
from pptx.enum.shapes import MSO_SHAPE

prs = Presentation()
prs.slide_width = Inches(13.333)
prs.slide_height = Inches(7.5)
blank = prs.slide_layouts[6]

for i in range(1, 13):
    s = prs.slides.add_slide(blank)
    bg = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, 0, 0, prs.slide_width, prs.slide_height)
    bg.fill.solid()
    bg.fill.fore_color.rgb = RGBColor(0x1F, 0x7A, 0x4D) if i % 2 else RGBColor(0xF2, 0xF4, 0xF0)
    bg.line.fill.background()

    for x, y, color in [(0, 0, RGBColor(0xD9, 0x32, 0x2A)), (prs.slide_width - Inches(0.7), 0, RGBColor(0xE0, 0xB1, 0x2A)),
                        (0, prs.slide_height - Inches(0.7), RGBColor(0x2A, 0x6B, 0xD9)), (prs.slide_width - Inches(0.7), prs.slide_height - Inches(0.7), RGBColor(0x8A, 0x2A, 0xD9))]:
        m = s.shapes.add_shape(MSO_SHAPE.RECTANGLE, int(x), int(y), Inches(0.7), Inches(0.7))
        m.fill.solid()
        m.fill.fore_color.rgb = color
        m.line.fill.background()

    box = s.shapes.add_textbox(Inches(0.6), Inches(0.6), Inches(9), Inches(1.2))
    box.text_frame.text = f"第 {i} 页 · 华中农业大学简介"
    box.text_frame.paragraphs[0].font.size = Pt(40)
    box.text_frame.paragraphs[0].font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF) if i % 2 else RGBColor(0x22, 0x22, 0x22)

    note = s.shapes.add_textbox(Inches(0.6), prs.slide_height - Inches(1.4), Inches(9), Inches(0.8))
    note.text_frame.text = f"四角方块必须完整可见 · SLIDE {i}"
    note.text_frame.paragraphs[0].font.size = Pt(22)
    note.text_frame.paragraphs[0].font.color.rgb = RGBColor(0xFF, 0xFF, 0xFF) if i % 2 else RGBColor(0x33, 0x33, 0x33)

prs.save(r'D:\MovedFromC\Documents_ChatGPT\资料哭\tests\ppt-real-169.pptx')
print('ok', len(prs.slides.__iter__.__self__._sldIdLst))
