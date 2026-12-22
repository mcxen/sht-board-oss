package main

import "testing"

func TestExtractSPUnzipPasswords(t *testing.T) {
	got := extractSPUnzipPasswords("解压密码：abc123\n链接在上面")
	if len(got) != 1 || got[0] != "abc123" {
		t.Fatalf("got %#v", got)
	}
	got = extractSPUnzipPasswords("忘设解压密码了，这样吧")
	if len(got) != 0 {
		t.Fatalf("false positive %#v", got)
	}
	got = extractSPShareCodes("链接: https://pan.baidu.com/s/1xx 提取码: ugjk")
	if len(got) != 1 || got[0] != "ugjk" {
		t.Fatalf("code %#v", got)
	}
}

func TestFormatResourceCopy(t *testing.T) {
	s := formatResourceCopy([]Link{{
		Type: "pan", URL: "https://pan.baidu.com/s/1xx?pwd=ugjk",
		Password: "abc123", Code: "ugjk",
	}})
	if s != "https://pan.baidu.com/s/1xx?pwd=ugjk\n解压密码: abc123" {
		t.Fatalf("got %q", s)
	}
}
