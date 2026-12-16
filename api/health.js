// GET /api/health — cek server Farvis Agent hidup.
// models: hanya penanda key terisi/tidak (boolean), nilai key
// tidak pernah ditampilkan.
module.exports = (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({
    ok: true, service: 'farvis-agent', time: new Date().toISOString(),
    models: {
      deepseek: !!process.env.YUPI_DEEPSEEK_API_KEY,
      qwen: !!process.env.YUPI_QWEN_API_KEY,
      claude: !!process.env.YUPI_CLAUDE_API_KEY,
      gpt: !!process.env.YUPI_GPT_API_KEY,
    },
  });
};
