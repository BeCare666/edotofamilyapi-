import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Put,
  Delete,
  Req,
  UseGuards,
  UnauthorizedException,
} from '@nestjs/common';
import { CreateQuestionDto } from './dto/create-question.dto';
import { GetQuestionDto } from './dto/get-questions.dto';
import { UpdateQuestionDto } from './dto/update-question.dto';
import { QuestionService } from './questions.service';
import { JwtAuthGuard } from 'src/auth/jwt-auth.guard';
import { SuperAdminOnly } from '../auth/super-admin-only.decorator';
import { Public } from '../auth/public.decorator';
import { SensitiveAction } from '../auth/step-up';
import { Access } from '../auth/access';
import { hasRole, TEAM_MEMBER } from '../auth/roles.decorator';

@Controller('questions')
export class QuestionController {
  constructor(private questionService: QuestionService) { }
  // show all
  // TODO: there is a bug in displaying all questions
  // In product single page front-end all the questions apperaed. It should be based on product ID.
  @Public()
  @Get()
  findAll(@Query() query: GetQuestionDto) {
    return this.questionService.findAllQuestions(query);
  }
  // show one
  @Public()
  @Get(':id')
  find(@Param('id') id: string) {
    return this.questionService.findQuestion(+id);
  }
  // create
  @Post()
  @UseGuards(JwtAuthGuard)
  create(@Body() dto: CreateQuestionDto, @Req() req: any) {
    // Le jeton porte « id » (auth/session.ts), pas « userId » (corrigé le 28/10/2026)
    const userId = Number(req.user?.id);
    if (!userId) {
      throw new UnauthorizedException('User not authenticated');
    }
    return this.questionService.create({ ...dto, user_id: userId });
  }

  // Réponse : super admin, et l'équipe « Avis et questions » en « Gérer » (étape 5), qui ne réécrit pas la question du client
  @Access('reviews', 'manage')
  @Put(':id')
  update(
    @Param('id') id: string,
    @Body() updateQuestionDto: UpdateQuestionDto,
    @Req() req: any,
  ) {
    const answer = updateQuestionDto?.answer;
    const dto = hasRole(req.user, TEAM_MEMBER) ? (answer === undefined ? {} : { answer }) : updateQuestionDto;
    return this.questionService.update(+id, dto);
  }

  // delete
  @SuperAdminOnly()
  @SensitiveAction() // audit 3.1 : code redemandé
  @Delete(':id')
  delete(@Param('id') id: string) {
    return this.questionService.remove(+id);
  }
}
