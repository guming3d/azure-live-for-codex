// Test build only. UI Automation runs off the UI thread and can only target this window.
using System;
using System.Threading;
using System.Windows.Forms;

static class Fixture
{
    public static IntPtr Window;
    public static volatile int PointerX;

    [STAThread]
    static void Main()
    {
        var form = new Form { Text = "Skydive test window", Width = 360, Height = 210, StartPosition = FormStartPosition.CenterScreen };
        var editor = new TextBox { AccessibleName = "Draft", Left = 10, Top = 10, Width = 310 };
        var password = new TextBox { AccessibleName = "Private field", Left = 10, Top = 45, Width = 310, PasswordChar = '*', Text = "hidden-test-value" };
        var change = new Button { Text = "Preview", Left = 10, Top = 85, Width = 130 };
        change.Click += (s, e) => {
            if (change.Text == "Preview") change.Text = "Submit";
            else PointerX = 100;
        };
        form.Controls.AddRange(new Control[] { editor, password, change });
        form.Shown += (s, e) => {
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
