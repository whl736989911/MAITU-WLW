package com.fireplatform.analytics;

import com.fireplatform.shared.ApiError;
import java.io.*;
import java.util.List;
import java.util.Map;
import org.apache.pdfbox.pdmodel.*;
import org.apache.pdfbox.pdmodel.common.PDRectangle;
import org.apache.pdfbox.pdmodel.font.PDType0Font;
import org.apache.pdfbox.pdmodel.graphics.image.PDImageXObject;
import org.apache.poi.ss.usermodel.CellStyle;
import org.apache.poi.ss.usermodel.CellType;
import org.apache.poi.ss.usermodel.Sheet;
import org.apache.poi.xssf.streaming.SXSSFWorkbook;
import org.springframework.stereotype.Component;
import static com.fireplatform.analytics.AnalysisTopic.*;

@Component
public class ReportFiles {
    public byte[] render(String format,String scope,Query q,List<Table> tables,Map<String,List<byte[]>> photos) {
        var header=List.of("消防设备运行与维护报告",scope,"时段："+q.from().toLocalDate()+" 至 "+q.to().minusDays(1).toLocalDate()+"（北京时间）",
            "数据截止："+time(q.asOf())+"  ·  "+(q.includeTests()?"包含测试报警":"排除当前复核为测试的报警组"));
        try(var out=new ByteArrayOutputStream()) {
            if(format.equals("XLSX"))excel(out,header,tables);
            else pdf(out,header,tables,photos);
            return out.toByteArray();
        } catch(IOException e){throw new ApiError(503,"REPORT_UNAVAILABLE","报告生成失败，请检查字体及所附照片");}
    }
    private void excel(OutputStream out,List<String> title,List<Table> tables) throws IOException {
        try(var book=new SXSSFWorkbook(100)) {
            book.setCompressTempFiles(true);
            var heading=book.createCellStyle();var font=book.createFont();font.setBold(true);heading.setFont(font);
            var summary=book.createSheet("报告汇总");summary.setDefaultColumnWidth(32);
            int line=0;for(String s:title)write(summary,line++,List.of(s),heading);
            int number=0;
            for(var table:tables){
                String name=org.apache.poi.ss.util.WorkbookUtil.createSafeSheetName((++number)+" "+table.title());
                write(summary,++line,List.of(name,table.note()),heading);line++;
                for(var m:table.metrics())write(summary,line++,List.of(m.label(),m.value(),m.unit()),null);
                for(var chart:table.charts())for(var b:chart.bars())write(summary,line++,List.of(chart.title(),b.label(),Double.toString(b.value()),chart.unit()),null);
                var sheet=book.createSheet(name);sheet.setDefaultColumnWidth(24);sheet.createFreezePane(1,1);
                write(sheet,0,table.columns(),heading);int row=0;
                for(var values:table.rows())write(sheet,++row,values,null);
                sheet.setAutoFilter(new org.apache.poi.ss.util.CellRangeAddress(0,row,0,table.columns().size()-1));
            }
            book.write(out);
        }
    }
    private void write(Sheet sheet,int index,List<String> values,CellStyle style){
        var row=sheet.createRow(index);int col=0;
        for(String value:values){
            if(value.length()>32767)throw ApiError.bad("字段超出 Excel 单元格上限，请缩小范围");
            var cell=row.createCell(col++,CellType.STRING);cell.setCellValue(value);if(style!=null)cell.setCellStyle(style);
        }
    }
    private void pdf(OutputStream out,List<String> title,List<Table> tables,Map<String,List<byte[]>> photos) throws IOException {
        try(var doc=new PDDocument();var input=ReportFiles.class.getResourceAsStream("/fonts/report-cjk.ttf")){
            if(input==null)throw new IOException("Missing report font");
            try(var page=new Pages(doc,PDType0Font.load(doc,input,true))){
                for(int i=0;i<title.size();i++)page.line(title.get(i),i==0?21:11);
                for(var t:tables){
                    page.room(80);page.y-=12;page.line(t.title()+"  /  "+t.total()+" 条",16);page.line(t.note(),10);
                    page.line(String.join("    ",t.metrics().stream().map(m->m.label()+"："+m.value()+m.unit()).toList()),12);
                    for(var c:t.charts())if(!c.bars().isEmpty()){
                        page.room(48);page.line(c.title(),11);
                        double max=c.bars().stream().mapToDouble(Bar::value).max().orElse(0);
                        for(var b:c.bars()){
                            page.line(b.label()+"   "+java.math.BigDecimal.valueOf(b.value()).stripTrailingZeros().toPlainString()+c.unit(),9);
                            if(max>0&&b.value()>0){page.stream.setNonStrokingColor(0.08f,0.46f,0.51f);page.stream.addRect(40,page.y+9,(float)(510*b.value()/max),3);page.stream.fill();}
                        }
                    }
                }
                for(var t:tables)if(!t.rows().isEmpty()){
                    page.room(80);page.y-=14;page.line(t.title()+" · 逐条明细",15);int i=0;
                    for(var row:t.rows()){
                        var text=new StringBuilder().append(++i).append(".  ");
                        for(int j=0;j<row.size();j++)if(!row.get(j).isBlank())text.append(t.columns().get(j)).append("：").append(row.get(j)).append("   ");
                        page.line(text.toString(),9);
                        if(t.columns().getFirst().equals("记录编号"))for(byte[] bytes:photos.getOrDefault(row.getFirst(),List.of())){
                            var image=PDImageXObject.createFromByteArray(doc,bytes,"现场照片");
                            float scale=Math.min(480f/image.getWidth(),180f/image.getHeight());float h=image.getHeight()*scale;
                            page.room(h+32);page.line("现场照片 · "+row.getFirst(),9);page.y-=h;page.stream.drawImage(image,40,page.y,image.getWidth()*scale,h);page.y-=14;
                        }
                        page.y-=4;
                    }
                }
            }
            doc.save(out);
        }
    }
    private static final class Pages implements Closeable {
        final PDDocument doc;final PDType0Font font;
        PDPageContentStream stream;float y;
        Pages(PDDocument doc,PDType0Font font){this.doc=doc;this.font=font;}
        void room(float height)throws IOException{
            if(y-height>=34)return;
            close();var page=new PDPage(PDRectangle.A4);doc.addPage(page);stream=new PDPageContentStream(doc,page);y=794;
            stream.beginText();stream.setFont(font,9);stream.newLineAtOffset(500,22);stream.showText("第 "+doc.getNumberOfPages()+" 页");stream.endText();
        }
        void line(String value,int size)throws IOException{
            if(value.isEmpty())return;
            var line=new StringBuilder();float width=0;
            for(int i=0;i<value.length();){
                int cp=value.codePointAt(i);i+=Character.charCount(cp);
                String ch=Character.isISOControl(cp)?" ":Character.toString(cp);float advance;
                try {advance=font.getStringWidth(ch);}catch(IllegalArgumentException unsupported){ch="□";advance=font.getStringWidth(ch);}
                advance*=size/1000f;
                if(width+advance>510){draw(line.toString(),size);line.setLength(0);width=0;}
                line.append(ch);width+=advance;
            }
            draw(line.toString(),size);
        }
        void draw(String text,int size)throws IOException{
            room(size+8);stream.setNonStrokingColor(0.08f,0.19f,0.26f);stream.beginText();stream.setFont(font,size);
            stream.newLineAtOffset(40,y);stream.showText(text);stream.endText();y-=size+8;
        }
        public void close()throws IOException{if(stream!=null)stream.close();}
    }
}
