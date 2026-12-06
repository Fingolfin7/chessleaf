"""Board-level piece recognition and silhouette network.

Input: a printed diagram's 8x8 grid, 3 x 512 x 512, values 0..1.
Outputs:
  logits  64 x 13, squares in image order (row 0 at the top), classes "1KQRBNPkqrbnp"
  mask    1 x 512 x 512 logits: where piece pixels are (silhouette, interior included)

A pretrained CNN reads the board; each square's features (pooled from two
scales) become a token, and a transformer lets every square see the rest of
the board (how this book draws empty hatched squares, White's and Black's
pieces) before deciding. A U-Net decoder draws the silhouettes.
"""
import timm
import torch
import torch.nn as nn
import torch.nn.functional as F

CLASSES = 13


class Up(nn.Module):
    def __init__(self, cin, cskip, cout):
        super().__init__()
        self.conv = nn.Sequential(
            nn.Conv2d(cin + cskip, cout, 3, padding=1, bias=False), nn.BatchNorm2d(cout), nn.ReLU(inplace=True),
            nn.Conv2d(cout, cout, 3, padding=1, bias=False), nn.BatchNorm2d(cout), nn.ReLU(inplace=True),
        )

    def forward(self, x, skip):
        x = F.interpolate(x, size=skip.shape[-2:], mode="bilinear", align_corners=False)
        return self.conv(torch.cat([x, skip], 1))


class PieceNet(nn.Module):
    def __init__(self, backbone="resnet34d", pretrained=True, dim=384, layers=4):
        super().__init__()
        self.encoder = timm.create_model(backbone, pretrained=pretrained, features_only=True, out_indices=(0, 1, 2, 3, 4))
        ch = self.encoder.feature_info.channels()  # strides 2, 4, 8, 16, 32
        self.ch = ch
        self.proj = nn.Sequential(nn.Linear(ch[2] * 2 + ch[3] * 2 + ch[4], dim), nn.LayerNorm(dim))
        self.pos = nn.Parameter(torch.zeros(1, 64, dim))
        nn.init.trunc_normal_(self.pos, std=0.02)
        block = nn.TransformerEncoderLayer(dim, 6, dim * 4, dropout=0.1, batch_first=True, norm_first=True, activation="gelu")
        self.context = nn.TransformerEncoder(block, layers)
        self.head = nn.Sequential(nn.LayerNorm(dim), nn.Linear(dim, CLASSES))
        self.local = nn.Linear(ch[2] * 2 + ch[3] * 2 + ch[4], CLASSES)
        self.up4 = Up(ch[4], ch[3], 192)
        self.up3 = Up(192, ch[2], 128)
        self.up2 = Up(128, ch[1], 64)
        self.up1 = Up(64, ch[0], 48)
        self.out = nn.Sequential(nn.Conv2d(48 + 3, 32, 3, padding=1), nn.ReLU(inplace=True), nn.Conv2d(32, 1, 1))
        # Where the true 8x8 grid lies in the input (x0, y0, x1, y1 as fractions),
        # to correct a board finder's frame.
        self.grid_reduce = nn.Sequential(nn.Conv2d(ch[3], 16, 1), nn.ReLU(inplace=True))
        self.grid = nn.Sequential(nn.Linear(16 * 32 * 32, 256), nn.GELU(), nn.Linear(256, 4))
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    def tokens(self, f8, f16, f32):
        # Per-square average and max at strides 8 and 16, average at 32 (2x2 cells per square at 512).
        pool = lambda f, op: op(f, (8, 8)).flatten(2).transpose(1, 2)
        parts = [
            pool(f8, F.adaptive_avg_pool2d), pool(f8, F.adaptive_max_pool2d),
            pool(f16, F.adaptive_avg_pool2d), pool(f16, F.adaptive_max_pool2d),
            pool(f32, F.adaptive_avg_pool2d),
        ]
        return torch.cat(parts, 2)

    def grid_box(self, f16):
        g = F.adaptive_avg_pool2d(self.grid_reduce(f16), (32, 32)).flatten(1)
        return self.grid(g) + torch.tensor([0.0, 0.0, 1.0, 1.0], device=g.device, dtype=g.dtype)

    def forward(self, x, with_mask=True, with_grid=False):
        z = (x - self.mean) / self.std
        f2, f4, f8, f16, f32 = self.encoder(z)
        raw = self.tokens(f8, f16, f32)
        t = self.proj(raw) + self.pos
        t = self.context(t)
        logits = self.head(t) + self.local(raw)
        if with_grid:
            box = self.grid_box(f16)
            if not with_mask:
                return logits, None, box
            return (*self._mask(x, f2, f4, f8, f16, f32, logits), box)
        if not with_mask:
            return logits, None
        return self._mask(x, f2, f4, f8, f16, f32, logits)

    def _mask(self, x, f2, f4, f8, f16, f32, logits):
        d = self.up4(f32, f16)
        d = self.up3(d, f8)
        d = self.up2(d, f4)
        d = self.up1(d, f2)
        # Silhouettes at half resolution (with the picture itself as a guide), upsampled.
        half = F.avg_pool2d(x, 2)
        mask = self.out(torch.cat([d, half], 1))
        mask = F.interpolate(mask, size=x.shape[-2:], mode="bilinear", align_corners=False)
        return logits, mask


if __name__ == "__main__":
    m = PieceNet(pretrained=False)
    n = sum(p.numel() for p in m.parameters())
    x = torch.rand(2, 3, 512, 512)
    lo, ma = m(x)
    print(n / 1e6, "M params", lo.shape, ma.shape)
