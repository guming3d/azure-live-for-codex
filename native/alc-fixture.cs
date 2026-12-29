// Test build only. UI Automation runs off the UI thread and can only target these two windows.
using System;
using System.Threading;
using System.Windows.Forms;

static class Fixture
{
    public static IntPtr Window, Second;
    public static volatile int PointerX;
    public static Action ChangeSource;

    [STAThread]
    static void Main()
    {
        var form = new Form { Text = "Skydive test window", Width = 360, Height = 210, StartPosition = FormStartPosition.CenterScreen };
        var destination = new Form { Text = "Skydive destination", Width = 360, Height = 210, StartPosition = FormStartPosition.CenterScreen };
        destination.Controls.Add(new TextBox { AccessibleName = "Subject", Left = 10, Top = 10, Width = 310 });
        var editor = new TextBox { AccessibleName = "Draft", Left = 10, Top = 10, Width = 310 };
        ChangeSource = () => form.Invoke(new Action(() => editor.Text = "Amended draft"));
        var password = new TextBox { AccessibleName = "Private field", Left = 10, Top = 45, Width = 310, PasswordChar = '*', Text = "hidden-test-value" };
        var change = new Button { Text = "Preview", Left = 10, Top = 85, Width = 130 };
        change.Click += (s, e) => change.Text = "Submit";
        var region = new ComboBox { AccessibleName = "Region", Left = 155, Top = 85, Width = 150, DropDownStyle = ComboBoxStyle.DropDownList };
        region.Items.Add("North");
        form.Controls.AddRange(new Control[] { editor, password, change, region });
        form.Shown += (s, e) => {
            // InputExecutor hides the helper console, which also hides the first WinForms show.
            form.Hide();
            destination.Show();
            Second = destination.Handle;
            form.Show();
            Window = form.Handle;
            var worker = new Thread(() => {
                Desktop.Main();
                form.BeginInvoke(new Action(form.Close));
            });
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
        };
        Application.Run(form);
    }
}
