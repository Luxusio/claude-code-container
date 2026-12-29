using System; using System.Collections.Generic; using System.Drawing; using System.IO; using System.Windows.Forms;
class Ledger : Form {
  ListView list = new ListView(); TextBox what = new TextBox(), sum = new TextBox(); ComboBox kind = new ComboBox(); Label total = new Label(); int all = 0;
  Ledger() {
    Text = "가계부"; Width = 640; Height = 520;
    var menu = new MenuStrip(); var file = new ToolStripMenuItem("파일(&F)"); file.DropDownItems.Add("저장...",null,(s,e) => Save()); file.DropDownItems.Add("끝내기",null,(s,e) => Close()); menu.Items.Add(file); Controls.Add(menu); MainMenuStrip = menu;
    what.AccessibleName = "내용"; what.SetBounds(20,50,220,26); sum.AccessibleName = "금액"; sum.SetBounds(250,50,110,26); kind.AccessibleName = "종류"; kind.Items.AddRange(new object[] {"지출","수입"}); kind.SelectedIndex = 0; kind.DropDownStyle = ComboBoxStyle.DropDownList; kind.SetBounds(370,50,90,26);
    var add = new Button(); add.Text = "추가"; add.SetBounds(470,49,80,28); add.Click += (s,e) => Add();
    list.View = View.Details; list.FullRowSelect = true; list.Columns.Add("내용",260); list.Columns.Add("종류",80); list.Columns.Add("금액",140); list.SetBounds(20,90,580,300);
    var drop = new Button(); drop.Text = "선택한 줄 지우기"; drop.SetBounds(20,400,140,30); drop.Click += (s,e) => { if (list.SelectedItems.Count == 0) { MessageBox.Show("먼저 줄을 고르세요.","가계부"); return; } if (MessageBox.Show("지울까요?","가계부",MessageBoxButtons.YesNo) == DialogResult.Yes) list.Items.Remove(list.SelectedItems[0]); };
    total.SetBounds(380,405,220,26); total.Text = "합계 0원"; Controls.AddRange(new Control[] {what,sum,kind,add,list,drop,total});
  }
  void Add() { int n = int.Parse(sum.Text); all += n; list.Items.Add(new ListViewItem(new[] {what.Text,(string)kind.SelectedItem,n.ToString("N0")})); total.Text = "합계 " + all.ToString("N0") + "원"; what.Text = ""; sum.Text = ""; what.Focus(); }
  void Save() { var d = new SaveFileDialog(); d.Filter = "CSV|*.csv"; d.FileName = "ledger.csv"; if (d.ShowDialog() != DialogResult.OK) return; using (var w = new StreamWriter(d.FileName)) foreach (ListViewItem i in list.Items) w.WriteLine(i.SubItems[0].Text + "," + i.SubItems[2].Text); }
  [STAThread] static void Main() { Application.EnableVisualStyles(); Application.Run(new Ledger()); }
}
